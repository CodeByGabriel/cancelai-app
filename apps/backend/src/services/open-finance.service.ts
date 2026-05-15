/**
 * Open Finance Service
 *
 * Integra com o Pluggy SDK para conexao bancaria via Open Finance Brasil.
 *
 * DECISOES:
 * - Cliente Pluggy instanciado lazily (evita falha se env vars ausentes)
 * - Circuit breaker via opossum para todas as chamadas ao agregador
 * - Nenhum dado persistido — connectionIds sao efemeros
 * - LGPD: merchant.cnpj e paymentData sao descartados antes de retornar
 */

import { PluggyClient } from 'pluggy-sdk';
import type {
  Transaction as PluggyTransaction,
  Account as PluggyAccount,
} from 'pluggy-sdk';
import CircuitBreaker from 'opossum';

// ═══════════════════════════════════════════════════════════════
// TIPOS PUBLICOS
// ═══════════════════════════════════════════════════════════════

export interface OpenFinanceLink {
  readonly accessToken: string;
}

export interface OpenFinanceAccount {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly subtype: string;
  readonly number: string;
}

export interface OpenFinanceTransaction {
  readonly id: string;
  readonly date: Date;
  readonly description: string;
  readonly descriptionRaw: string | null;
  readonly amount: number;
  readonly type: 'DEBIT' | 'CREDIT';
  readonly category: string | null;
  readonly merchantName: string | null;
}

// ═══════════════════════════════════════════════════════════════
// CONFIGURACAO
// ═══════════════════════════════════════════════════════════════

const AGGREGATOR_CLIENT_ID = process.env['AGGREGATOR_CLIENT_ID'] ?? '';
const AGGREGATOR_CLIENT_SECRET = process.env['AGGREGATOR_CLIENT_SECRET'] ?? '';

export function isOpenFinanceConfigured(): boolean {
  return AGGREGATOR_CLIENT_ID.length > 0 && AGGREGATOR_CLIENT_SECRET.length > 0;
}

// ═══════════════════════════════════════════════════════════════
// CLIENTE LAZY
// ═══════════════════════════════════════════════════════════════

let pluggyClient: PluggyClient | null = null;

function getClient(): PluggyClient {
  if (!isOpenFinanceConfigured()) {
    throw new Error('Open Finance nao configurado: AGGREGATOR_CLIENT_ID e AGGREGATOR_CLIENT_SECRET sao obrigatorios');
  }
  if (!pluggyClient) {
    pluggyClient = new PluggyClient({
      clientId: AGGREGATOR_CLIENT_ID,
      clientSecret: AGGREGATOR_CLIENT_SECRET,
    });
  }
  return pluggyClient;
}

// ═══════════════════════════════════════════════════════════════
// CIRCUIT BREAKER
// ═══════════════════════════════════════════════════════════════

const breakerOptions = {
  timeout: 15_000,
  errorThresholdPercentage: 50,
  resetTimeout: 30_000,
  name: 'pluggy-api',
};

function createBreaker<T>(fn: (...args: never[]) => Promise<T>): CircuitBreaker {
  return new CircuitBreaker(fn, breakerOptions);
}

// ═══════════════════════════════════════════════════════════════
// FUNCOES PUBLICAS
// ═══════════════════════════════════════════════════════════════

/**
 * Cria um connect token para o widget Pluggy Connect.
 * O token permite ao frontend abrir o widget sem expor credenciais.
 */
const createLinkBreaker = createBreaker(async (): Promise<OpenFinanceLink> => {
  const client = getClient();
  const result = await client.createConnectToken();
  return { accessToken: result.accessToken };
});

export async function createLink(): Promise<OpenFinanceLink> {
  return createLinkBreaker.fire() as Promise<OpenFinanceLink>;
}

/**
 * Erro tipado lancado pelo polling de status do item.
 * O controller mapeia o codigo para o HTTP status apropriado.
 */
export class ItemPollingError extends Error {
  constructor(
    message: string,
    readonly code: 'LOGIN_ERROR' | 'OUTDATED' | 'WAITING_USER_INPUT' | 'POLL_TIMEOUT' | 'ITEM_ERROR',
    readonly status?: string,
  ) {
    super(message);
    this.name = 'ItemPollingError';
  }
}

/**
 * Logger minimal aceito pelo polling — compativel com pino/fastify.log.
 */
export interface PollLogger {
  readonly info: (obj: object, msg?: string) => void;
}

// fetchItem isolado em seu proprio breaker — chamado em loop pelo polling.
const fetchItemBreaker = createBreaker(async (itemId: string) => {
  const client = getClient();
  return client.fetchItem(itemId);
});

/**
 * Aguarda o item terminar a atualizacao no Pluggy antes de permitir
 * leitura de contas/transacoes. Pluggy atualiza o item de forma assincrona
 * apos o usuario submeter credenciais no widget — pular essa espera resulta
 * em contas vazias.
 *
 * - Intervalo: 5s entre tentativas
 * - Timeout maximo: 120s (Railway tem timeout de 5min por request)
 * - Status terminais de sucesso: UPDATED
 * - Status terminais de erro: LOGIN_ERROR, OUTDATED, WAITING_USER_INPUT
 * - Status transitorios: UPDATING, LOGIN_IN_PROGRESS, CREATED, MERGING
 */
const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_MS = 120_000;

export async function waitForItemReady(itemId: string, log?: PollLogger): Promise<void> {
  const start = Date.now();
  let attempt = 0;

  while (Date.now() - start < POLL_MAX_MS) {
    attempt++;
    const item = await fetchItemBreaker.fire(itemId) as { status: string };
    const elapsedMs = Date.now() - start;

    log?.info({ itemId, attempt, status: item.status, elapsedMs }, '[Open Finance] poll item status');

    switch (item.status) {
      case 'UPDATED':
        return;
      case 'LOGIN_ERROR':
        throw new ItemPollingError('Credenciais invalidas no banco. Conecte novamente.', 'LOGIN_ERROR', item.status);
      case 'OUTDATED':
        throw new ItemPollingError('Conexao com o banco expirou. Conecte novamente.', 'OUTDATED', item.status);
      case 'WAITING_USER_INPUT':
        throw new ItemPollingError('O banco precisa de interacao adicional (MFA). Conecte novamente pelo widget.', 'WAITING_USER_INPUT', item.status);
      // UPDATING, LOGIN_IN_PROGRESS, CREATED, MERGING — continuar esperando
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  throw new ItemPollingError('O banco demorou demais para responder. Tente novamente em alguns minutos.', 'POLL_TIMEOUT');
}

/**
 * Lista contas associadas a um item (conexao bancaria).
 * Aguarda item ficar UPDATED antes de buscar contas (evita lista vazia).
 * LGPD: Remove dados sensiveis (owner, taxNumber) antes de retornar.
 */
const fetchAccountsBreaker = createBreaker(async (itemId: string): Promise<readonly OpenFinanceAccount[]> => {
  const client = getClient();
  const response = await client.fetchAccounts(itemId);
  return response.results.map((account: PluggyAccount) => ({
    id: account.id,
    name: account.name,
    type: account.type,
    subtype: account.subtype,
    number: account.number,
  }));
});

export async function getAccounts(itemId: string, log?: PollLogger): Promise<readonly OpenFinanceAccount[]> {
  await waitForItemReady(itemId, log);
  return fetchAccountsBreaker.fire(itemId) as Promise<readonly OpenFinanceAccount[]>;
}

/**
 * Busca transacoes de uma conta no periodo especificado.
 * LGPD: Remove dados de pagamento (CPF/CNPJ, conta, agencia) antes de retornar.
 */
const getTransactionsBreaker = createBreaker(
  async (accountId: string, dateRange: { readonly from: Date; readonly to: Date }): Promise<readonly OpenFinanceTransaction[]> => {
    const client = getClient();

    const allTransactions: PluggyTransaction[] = [];
    let page = 1;
    const pageSize = 500;
    const MAX_PAGES = 50;
    let hasMore = true;

    while (hasMore && page <= MAX_PAGES) {
      const response = await client.fetchTransactions(accountId, {
        from: dateRange.from.toISOString().split('T')[0]!,
        to: dateRange.to.toISOString().split('T')[0]!,
        page,
        pageSize,
      });

      allTransactions.push(...response.results);
      hasMore = response.results.length === pageSize;
      page++;
    }

    return allTransactions.map((tx: PluggyTransaction): OpenFinanceTransaction => ({
      id: tx.id,
      date: tx.date instanceof Date ? tx.date : new Date(tx.date),
      description: tx.description,
      descriptionRaw: tx.descriptionRaw,
      amount: tx.amount,
      type: tx.type,
      category: tx.category,
      merchantName: tx.merchant?.name ?? null,
    }));
  }
);

export async function getTransactions(
  accountId: string,
  dateRange: { readonly from: Date; readonly to: Date },
): Promise<readonly OpenFinanceTransaction[]> {
  return getTransactionsBreaker.fire(accountId, dateRange) as Promise<readonly OpenFinanceTransaction[]>;
}

/**
 * Revoga acesso a um item (conexao bancaria).
 * Remove todos os dados associados no Pluggy.
 */
const revokeConnectionBreaker = createBreaker(async (itemId: string): Promise<boolean> => {
  const client = getClient();
  await client.deleteItem(itemId);
  return true;
});

export async function revokeConnection(itemId: string): Promise<boolean> {
  return revokeConnectionBreaker.fire(itemId) as Promise<boolean>;
}

# FIX: Open Finance "Conectar Banco" — De Erro 500 Para Funcional

> **Problema:** Clicar "Conectar meu banco" retorna "Erro interno do servidor"
> **Causa provável:** Backend não tem credenciais Pluggy configuradas, SDK não instalado
> corretamente, ou o endpoint de connect token está crashando.
> **Resultado esperado:** Usuário clica → widget Pluggy abre → conecta banco →
> transações são puxadas → pipeline analisa → assinaturas detectadas

---

```
/ultraplan

Use @senior-backend, @backend-architect, @frontend-developer, @error-detective e @debugger.
Aplique skills: senior-backend.

CONTEXTO: O Cancelai tem uma feature "Conectar banco" via Open Finance Brasil
usando Pluggy como agregador. A feature está quebrada — retorna "Erro interno
do servidor" quando o usuário clica em "Conectar meu banco".

O projeto está em: https://github.com/CodeByGabriel/cancelai
Stack: Next.js 14 (frontend) + Fastify (backend), ambos no Railway.

OBJETIVO: Fazer a integração Pluggy funcionar end-to-end:
1. Backend gera connect token via Pluggy SDK
2. Frontend abre widget Pluggy com o token
3. Usuário conecta banco no widget
4. Backend puxa transações via Pluggy API
5. Transações passam pelo pipeline de detecção
6. Assinaturas são mostradas nos resultados

---

## PASSO 1: DIAGNOSTICAR O ERRO ATUAL

Primeiro, encontre e leia TODOS os arquivos relacionados a Open Finance:

  find . -type f \( -name "*.ts" -o -name "*.tsx" -o -name "*.js" \) | xargs grep -l "pluggy\|open.finance\|openfinance\|conectar.*banco\|connect.*bank" 2>/dev/null

Leia CADA arquivo encontrado. Identifique:
1. Qual endpoint o frontend chama quando clica "Conectar meu banco"?
2. O que esse endpoint faz no backend?
3. Onde o erro 500 está sendo gerado?
4. O pluggy-sdk (ou pluggy-js) está instalado no backend?
   grep -r "pluggy" apps/backend/package.json
5. O react-pluggy-connect está instalado no frontend?
   grep -r "pluggy" apps/frontend/package.json
6. As variáveis PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET estão definidas?
   grep -r "PLUGGY" apps/backend/src/

Rode o backend localmente e teste o endpoint que retorna erro:
  npm run dev:backend
  # Teste o endpoint (provavelmente algo como):
  curl http://localhost:3001/api/open-finance/connect-token 2>&1
  curl http://localhost:3001/api/open-finance/link 2>&1
  # Veja o erro exato nos logs do terminal

CRITÉRIO: Causa raiz do erro 500 identificada e documentada.

---

## PASSO 2: INSTALAR DEPENDÊNCIAS PLUGGY

No BACKEND (apps/backend/):
  cd apps/backend
  npm install pluggy-sdk

  O pacote pluggy-sdk (antes chamado pluggy-js) é o SDK oficial Node.js.
  Ele fornece: PluggyClient, createConnectToken, fetchItem, fetchTransactions, etc.

No FRONTEND (apps/frontend/):
  cd apps/frontend
  npm install react-pluggy-connect

  O pacote react-pluggy-connect é o widget React oficial que abre o modal
  de conexão bancária. Ele precisa de um connectToken gerado pelo backend.

Verifique instalação:
  grep "pluggy-sdk" apps/backend/package.json
  grep "react-pluggy-connect" apps/frontend/package.json

CRITÉRIO: Ambos os pacotes instalados sem erros.

---

## PASSO 3: CONFIGURAR CREDENCIAIS PLUGGY

O Pluggy precisa de CLIENT_ID e CLIENT_SECRET que o usuário obtém
no dashboard do Pluggy (https://dashboard.pluggy.ai).

3A. No código backend, verifique/crie a configuração:

  // Em apps/backend/src/config/ ou onde as env vars são lidas:
  const PLUGGY_CLIENT_ID = process.env.PLUGGY_CLIENT_ID;
  const PLUGGY_CLIENT_SECRET = process.env.PLUGGY_CLIENT_SECRET;

  if (!PLUGGY_CLIENT_ID || !PLUGGY_CLIENT_SECRET) {
    console.warn('⚠️ PLUGGY_CLIENT_ID ou PLUGGY_CLIENT_SECRET não configurados. Open Finance desabilitado.');
  }

3B. Criar arquivo .env.example na raiz (se não existir) com:
  PLUGGY_CLIENT_ID=seu_client_id_aqui
  PLUGGY_CLIENT_SECRET=seu_client_secret_aqui

3C. NÃO hardcode credenciais. NUNCA commit .env.
  Verifique que .env está no .gitignore:
  grep ".env" .gitignore

3D. Para SANDBOX/TESTE (sem credenciais reais):
  O Pluggy oferece connectors sandbox que não precisam de banco real.
  O widget aceita a prop includeSandbox={true} para mostrar bancos de teste.
  
  Para modo sandbox, o backend ainda precisa de CLIENT_ID e CLIENT_SECRET
  válidos (obtidos no dashboard.pluggy.ai com conta gratuita).

CRITÉRIO: Variáveis de ambiente documentadas. .env.example criado.

---

## PASSO 4: IMPLEMENTAR/CORRIGIR BACKEND — CONNECT TOKEN ENDPOINT

O backend precisa de um endpoint que gera o connect token do Pluggy.
Este token é temporário e limitado — é seguro enviá-lo ao frontend.

Verifique se o endpoint já existe. Se existir, corrija. Se não, crie:

  // apps/backend/src/controllers/open-finance.controller.ts (ou equivalente)
  // OU apps/backend/src/routes/open-finance.routes.ts

  import { PluggyClient } from 'pluggy-sdk';

  const PLUGGY_CLIENT_ID = process.env.PLUGGY_CLIENT_ID || '';
  const PLUGGY_CLIENT_SECRET = process.env.PLUGGY_CLIENT_SECRET || '';

  // Endpoint: POST /api/open-finance/connect-token
  async function createConnectToken(request, reply) {
    // Verificar se credenciais estão configuradas
    if (!PLUGGY_CLIENT_ID || !PLUGGY_CLIENT_SECRET) {
      return reply.status(503).send({
        error: 'Open Finance não configurado',
        message: 'Credenciais do Pluggy não foram configuradas no servidor.'
      });
    }

    try {
      const client = new PluggyClient({
        clientId: PLUGGY_CLIENT_ID,
        clientSecret: PLUGGY_CLIENT_SECRET,
      });

      // Gera connect token (expira em poucos minutos)
      const connectToken = await client.createConnectToken();
      
      return reply.send({ accessToken: connectToken.accessToken });
    } catch (error) {
      console.error('Erro ao criar connect token Pluggy:', error);
      return reply.status(500).send({
        error: 'Falha ao conectar com Open Finance',
        message: 'Não foi possível iniciar a conexão bancária. Tente novamente.'
      });
    }
  }

IMPORTANTE: O PluggyClient aceita clientId e clientSecret, NÃO apiKey.
A API key é gerada internamente pelo SDK. Não confunda os dois.

Registre a rota no Fastify:
  fastify.post('/api/open-finance/connect-token', createConnectToken);

CRITÉRIO: curl POST http://localhost:3001/api/open-finance/connect-token retorna { accessToken: "..." }

---

## PASSO 5: IMPLEMENTAR/CORRIGIR BACKEND — FETCH TRANSACTIONS ENDPOINT

Depois que o usuário conecta o banco via widget, o frontend recebe um itemId.
O backend precisa de um endpoint que recebe esse itemId e puxa as transações.

  // Endpoint: POST /api/open-finance/analyze
  // Body: { itemId: string }
  async function analyzeOpenFinance(request, reply) {
    const { itemId } = request.body as { itemId: string };

    if (!itemId) {
      return reply.status(400).send({ error: 'itemId é obrigatório' });
    }

    try {
      const client = new PluggyClient({
        clientId: PLUGGY_CLIENT_ID,
        clientSecret: PLUGGY_CLIENT_SECRET,
      });

      // 1. Buscar informações do item (conta conectada)
      const item = await client.fetchItem(itemId);
      console.log(`Conta conectada: ${item.connector.name} (${item.status})`);

      // 2. Buscar contas do item
      const accounts = await client.fetchAccounts(itemId);
      
      // 3. Buscar transações de CADA conta (últimos 3 meses)
      const threeMonthsAgo = new Date();
      threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

      let allTransactions = [];

      for (const account of accounts.results) {
        let page = 1;
        let hasMore = true;

        while (hasMore) {
          const txResponse = await client.fetchTransactions(account.id, {
            from: threeMonthsAgo.toISOString().split('T')[0], // YYYY-MM-DD
            page,
            pageSize: 500,
          });

          allTransactions.push(...txResponse.results);
          hasMore = txResponse.results.length === txResponse.pageSize;
          page++;
        }
      }

      console.log(`Total transações recuperadas: ${allTransactions.length}`);

      // 4. Adaptar transações pro formato do pipeline do Cancelai
      const adaptedTransactions = allTransactions.map(tx => ({
        date: new Date(tx.date),
        description: tx.description || tx.descriptionRaw || '',
        amount: Math.abs(tx.amount), // Pluggy retorna negativo pra débitos
        type: tx.type === 'DEBIT' ? 'debit' : 'credit',
        category: tx.category || undefined,
        // Campos extras do Pluggy que podem ajudar na detecção:
        merchantName: tx.merchant?.name || undefined,
        paymentMethod: tx.paymentData?.paymentMethod || undefined,
      }));

      // 5. Passar as transações pelo pipeline de detecção do Cancelai
      //    Reutilizar a MESMA lógica que o upload de CSV/PDF usa
      //    O pipeline espera um array de Transaction[]
      
      // OPÇÃO A: Se existe um serviço/função que aceita transactions diretamente:
      // const results = await analysisService.analyzeTransactions(adaptedTransactions);
      
      // OPÇÃO B: Se o pipeline só aceita arquivo, adapte:
      // Encontre a função que o POST /api/analyze usa DEPOIS de parsear o arquivo
      // e chame-a diretamente com adaptedTransactions

      // Por agora, procure no código existente como o pipeline é chamado:
      //   grep -r "analyzeTransactions\|runPipeline\|processTransactions" apps/backend/src/

      // O resultado final deve ter o MESMO formato que o POST /api/analyze retorna

      return reply.send({
        success: true,
        source: 'open-finance',
        bankName: item.connector.name,
        accountCount: accounts.results.length,
        transactionCount: adaptedTransactions.length,
        // ... resultados da análise de assinaturas
      });

    } catch (error) {
      console.error('Erro ao analisar via Open Finance:', error);
      return reply.status(500).send({
        error: 'Falha ao analisar transações',
        message: error instanceof Error ? error.message : 'Erro desconhecido'
      });
    }
  }

Registre a rota:
  fastify.post('/api/open-finance/analyze', analyzeOpenFinance);

CRITÉRIO: Endpoint recebe itemId e retorna transações + análise de assinaturas.

---

## PASSO 6: INTEGRAR COM O PIPELINE EXISTENTE

A parte CRÍTICA é conectar as transações do Pluggy ao pipeline de detecção
que já funciona com CSV/PDF. NÃO reimplemente a lógica de detecção.

Procure no código como o pipeline é invocado atualmente:
  grep -rn "pipeline\|analyzeTransactions\|runPipeline\|processFile\|detect" apps/backend/src/services/ apps/backend/src/pipeline/

O fluxo atual de CSV/PDF provavelmente é:
  Upload → Parse (PDF/CSV) → Normalize → Group → Score → Sanity → AI → Results

Para Open Finance, o fluxo deve ser:
  Pluggy API → Adapt Transactions → Normalize → Group → Score → Sanity → AI → Results
  (pula o Upload e Parse, entra direto na Normalização)

Encontre o ponto de entrada do pipeline DEPOIS do parsing e chame-o
com as transações adaptadas do Pluggy.

Se o pipeline está acoplado ao parsing de arquivo, REFATORE:
  - Extraia a lógica de Normalize→Group→Score→Sanity→AI→Results
    pra uma função separada que aceita Transaction[]
  - O endpoint de upload chama: parse(file) → analyzeTransactions(parsed)
  - O endpoint Open Finance chama: adapt(pluggyData) → analyzeTransactions(adapted)

CRITÉRIO: Mesma lógica de detecção rodando para CSV e Open Finance.

---

## PASSO 7: IMPLEMENTAR/CORRIGIR FRONTEND — WIDGET PLUGGY

No frontend, o componente que mostra "Conectar meu banco" precisa:
1. Chamar o backend pra obter o connect token
2. Abrir o widget Pluggy com esse token
3. Receber o itemId no callback de sucesso
4. Chamar o backend pra analisar as transações

Encontre o componente atual:
  grep -rn "Conectar.*banco\|conectar.*banco\|openfinance\|pluggy\|PluggyConnect" apps/frontend/src/

Corrija ou implemente:

  // apps/frontend/src/components/BankConnect.tsx (ou onde quer que esteja)
  'use client';

  import { useState } from 'react';
  import { PluggyConnect } from 'react-pluggy-connect';

  export function BankConnect({ onAnalysisComplete, onError }) {
    const [isWidgetOpen, setIsWidgetOpen] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [connectToken, setConnectToken] = useState<string | null>(null);
    const [status, setStatus] = useState<'idle' | 'connecting' | 'analyzing' | 'error'>('idle');

    const API_URL = process.env.NEXT_PUBLIC_API_URL || '';

    // 1. Buscar connect token e abrir widget
    const handleConnect = async () => {
      setIsLoading(true);
      setStatus('connecting');
      try {
        const response = await fetch(`${API_URL}/api/open-finance/connect-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.message || 'Falha ao iniciar conexão');
        }

        const data = await response.json();
        setConnectToken(data.accessToken);
        setIsWidgetOpen(true);
      } catch (err) {
        console.error('Erro ao obter connect token:', err);
        setStatus('error');
        onError?.(err instanceof Error ? err.message : 'Erro ao conectar');
      } finally {
        setIsLoading(false);
      }
    };

    // 2. Callback quando usuário conecta banco com sucesso
    const handleSuccess = async (itemData: { item: { id: string } }) => {
      setIsWidgetOpen(false);
      setStatus('analyzing');
      const itemId = itemData.item.id;

      try {
        const response = await fetch(`${API_URL}/api/open-finance/analyze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ itemId }),
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.message || 'Falha ao analisar transações');
        }

        const results = await response.json();
        onAnalysisComplete?.(results);
      } catch (err) {
        console.error('Erro ao analisar:', err);
        setStatus('error');
        onError?.(err instanceof Error ? err.message : 'Erro ao analisar');
      }
    };

    // 3. Callback de erro do widget
    const handleError = (error: { message: string }) => {
      console.error('Erro no widget Pluggy:', error);
      setStatus('error');
      onError?.(error.message);
    };

    // 4. Callback de fechamento
    const handleClose = () => {
      setIsWidgetOpen(false);
      if (status === 'connecting') setStatus('idle');
    };

    return (
      <>
        {/* Botão de conectar */}
        <button
          onClick={handleConnect}
          disabled={isLoading || status === 'analyzing'}
          className="btn btn-primary w-full"
        >
          {isLoading ? 'Preparando conexão...' :
           status === 'analyzing' ? 'Analisando transações...' :
           'Conectar meu banco'}
        </button>

        {/* Mensagem de erro */}
        {status === 'error' && (
          <p className="text-red-600 text-sm mt-2">
            Erro ao conectar. Verifique sua conexão e tente novamente.
          </p>
        )}

        {/* Widget Pluggy (abre como modal) */}
        {isWidgetOpen && connectToken && (
          <PluggyConnect
            connectToken={connectToken}
            includeSandbox={true}  // MUDAR pra false em produção
            onSuccess={handleSuccess}
            onError={handleError}
            onClose={handleClose}
            // Eventos opcionais para feedback visual:
            onEvent={(payload) => {
              console.log('Pluggy event:', payload.event);
            }}
          />
        )}
      </>
    );
  }

NOTA SOBRE NEXT.JS: O react-pluggy-connect pode ter problemas com SSR.
Se der erro de "window is not defined", use dynamic import:

  import dynamic from 'next/dynamic';
  const PluggyConnect = dynamic(
    () => import('react-pluggy-connect').then(mod => mod.PluggyConnect),
    { ssr: false }
  );

CRITÉRIO: Widget abre ao clicar. Conectar banco sandbox funciona.

---

## PASSO 8: INTEGRAR BANKCONNECT NO HOMECONTENTS

O componente BankConnect precisa ser integrado no fluxo existente.
Quando o usuário seleciona a tab "Conectar banco":

1. Mostra a UI de "Conectar seu banco" (bancos suportados + botão)
2. Ao clicar, abre o widget Pluggy
3. Após conexão, status muda pra "Analisando transações..."
4. Resultados aparecem na mesma UI de resultados que o upload usa

Encontre onde a tab "Conectar banco" está implementada:
  grep -rn "Conectar banco\|conectar.banco\|method.*bank\|bankConnect" apps/frontend/src/

Integre o BankConnect nesse ponto. Os callbacks onAnalysisComplete
e onError devem alimentar o MESMO state machine que o upload usa
(provavelmente o useReducer do HomeContent com estados como
idle → processing → streaming → complete).

CRITÉRIO: Tab "Conectar banco" usa BankConnect. Resultados aparecem nos mesmos cards.

---

## PASSO 9: CONFIGURAR VARIÁVEIS NO RAILWAY

No Railway, adicione as variáveis de ambiente do Pluggy no serviço backend:

  PLUGGY_CLIENT_ID=<valor do dashboard.pluggy.ai>
  PLUGGY_CLIENT_SECRET=<valor do dashboard.pluggy.ai>

Para TESTAR sem credenciais reais ainda:
  O backend deve retornar erro 503 com mensagem amigável
  em vez de crashar com erro 500.

INSTRUÇÃO PRO USUÁRIO:
  1. Crie conta em https://dashboard.pluggy.ai (gratuita)
  2. Copie CLIENT_ID e CLIENT_SECRET do dashboard
  3. Adicione como variáveis no Railway (backend service → Variables)
  4. Redeploy o backend

CRITÉRIO: Backend retorna 503 com mensagem amigável quando credenciais não estão configuradas.
           Backend retorna connect token quando credenciais estão configuradas.

---

## PASSO 10: TRATAR EDGE CASES

10A. Widget não abre (react-pluggy-connect + Next.js SSR):
  Se der "window is not defined":
  - Use dynamic import com ssr: false (mostrado no Passo 7)

10B. CORS no endpoint de connect token:
  Verifique que as rotas /api/open-finance/* estão permitidas no CORS:
  grep -r "cors\|CORS" apps/backend/src/
  Se o CORS é restrito por path, adicione /api/open-finance/*

10C. Timeout na busca de transações:
  Pluggy pode levar 30-60s pra retornar transações de 3 meses.
  Configure timeout adequado no endpoint:
  fastify.post('/api/open-finance/analyze', { timeout: 120000 }, handler);

10D. Transações vazias:
  Se o banco não retorna transações (conta nova, sem movimentação):
  Retorne mensagem amigável, não erro.

10E. Item em status UPDATING:
  Depois de conectar, o item pode estar em status UPDATING.
  O backend deve esperar até status = UPDATED antes de buscar transações:

  async function waitForItemUpdate(client, itemId, maxWait = 60000) {
    const start = Date.now();
    while (Date.now() - start < maxWait) {
      const item = await client.fetchItem(itemId);
      if (item.status === 'UPDATED') return item;
      if (item.status === 'LOGIN_ERROR' || item.status === 'OUTDATED') {
        throw new Error(`Erro na conexão: ${item.status}`);
      }
      await new Promise(resolve => setTimeout(resolve, 3000)); // espera 3s
    }
    throw new Error('Timeout esperando atualização do banco');
  }

10F. Disconnect / Revogar acesso:
  Adicione endpoint pra revogar conexão:
  fastify.delete('/api/open-finance/connection/:itemId', async (req, reply) => {
    await client.deleteItem(itemId);
    reply.send({ success: true });
  });

CRITÉRIO: Todos os edge cases tratados. Nenhum crash silencioso.

---

## PASSO 11: TESTAR END-TO-END

Teste completo com sandbox:

1. Suba o backend: npm run dev:backend
2. Suba o frontend: npm run dev:frontend
3. Abra http://localhost:3000
4. Clique em "Conectar banco"
5. O botão "Conectar meu banco" deve:
   a. Chamar /api/open-finance/connect-token → receber token
   b. Abrir widget Pluggy em modal
6. No widget, selecione um banco SANDBOX (aparece com includeSandbox=true)
7. Faça login com credenciais de teste do Pluggy:
   Sandbox credentials: user=user1, password=pass1 (ou veja docs Pluggy)
8. Após conexão bem-sucedida:
   a. Widget fecha
   b. Status muda pra "Analisando..."
   c. Backend recebe itemId, busca transações, roda pipeline
   d. Resultados aparecem na tela de resultados

Se qualquer passo falhar, verifique os logs do backend e do browser console.

CRITÉRIO: Fluxo sandbox completo funciona do início ao fim.

---

## PASSO 12: DEPLOY E VERIFICAÇÃO

  turbo build
  turbo test
  turbo typecheck

  git add -A
  git commit -m "fix(open-finance): implement working Pluggy integration

  - Install pluggy-sdk (backend) and react-pluggy-connect (frontend)
  - Add connect token endpoint with proper error handling
  - Add analyze endpoint that fetches transactions and runs pipeline
  - Integrate PluggyConnect widget with Next.js dynamic import
  - Handle edge cases: SSR, CORS, timeouts, item status polling
  - Support sandbox mode for testing
  - Return 503 with friendly message when credentials not configured"

  git push origin main

INSTRUÇÃO FINAL PRO USUÁRIO:
  Depois do deploy, configure PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET
  no Railway → backend service → Variables. Sem isso, o botão vai mostrar
  "Open Finance não configurado" em vez de crashar com erro 500.

Atualize SCRATCHPAD.md: "Open Finance: integração Pluggy implementada"
Atualize ARCHITECTURE.md: documentar fluxo Open Finance
```

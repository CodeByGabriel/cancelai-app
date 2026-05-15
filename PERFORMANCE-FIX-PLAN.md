# Plano: Correção de Performance Cancelai

> Plano gerado em 2026-05-13 a partir do baseline em `docs/audits/PERFORMANCE.md`.
> Aplicar com Sonnet — uma fase por commit, build/lint/test entre cada uma.

## Alvo

| Métrica | Atual | Alvo | Gap |
|---------|-------|------|-----|
| Performance Score | 83 | ≥90 | +7 pts |
| LCP | 3.0s | ≤2.5s | -500ms |
| TBT | 470ms | ≤200ms | -270ms |

## Causa-raiz identificada (resumo da exploração)

1. **Hero h1 começa invisível** — `m.div` em [HomeContent.tsx:324-329](apps/frontend/src/components/HomeContent.tsx#L324) tem `initial={{ opacity: 0 }}` animando para `opacity: 1` em 250ms. Como o LCP é o h1 "Descubra assinaturas esquecidas" ([linha 338-341](apps/frontend/src/components/HomeContent.tsx#L338)), o LCP atrasa 250ms direto.
2. **SSR placeholder + hydration mismatch** — [HomeContent.tsx:295-310](apps/frontend/src/components/HomeContent.tsx#L295) retorna um esqueleto com `animate-pulse` até `isMounted=true`. Causa reflow visível ao hidratar.
3. **ShaderMesh começa animando imediatamente** — `speed=0.15` em [ShaderMesh.tsx:58](apps/frontend/src/components/ShaderMesh.tsx#L58) drena a main thread durante a janela crítica de hidratação.
4. **Sem `optimizePackageImports`** — motion e lucide-react são importados barrel-style, parsing extra no bundle.
5. **Sem preload da fonte do LCP** — Fraunces (font-display: swap) entra com FOUT visível.

---

## Fase 1 — Remover `opacity: 0` do hero (P0)

**Objetivo:** o h1 do hero fica visível no primeiro paint. Ganho estimado: **-250ms LCP**, **-30ms TBT** (menos cálculo de transform/opacity).

### Mudança em [HomeContent.tsx:323-330](apps/frontend/src/components/HomeContent.tsx#L323)

```tsx
// ANTES
{(state.status === 'idle' || state.status === 'error') && (
  <m.div
    key="idle"
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    transition={{ duration: 0.25 }}
  >

// DEPOIS
{(state.status === 'idle' || state.status === 'error') && (
  <m.div
    key="idle"
    initial={false}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    transition={{ duration: 0.25 }}
  >
```

> `initial={false}` instrui Framer Motion a **pular a animação inicial** no primeiro mount. As transições de saída (quando state muda para `processing`, etc.) continuam funcionando normalmente.

### Verificação
- Abrir `http://localhost:3000` em hard refresh — h1 deve aparecer instantaneamente, sem fade
- Submeter um arquivo → transição para "processing" ainda deve fadar suavemente
- Voltar ao idle → fade-in suave (porque `exit` ainda dispara)

**Commit:** `perf(hero): remover fade-in inicial para acelerar LCP`

---

## Fase 2 — SSR placeholder idêntico ao layout final (P0)

**Objetivo:** eliminar o salto visual quando `isMounted` vira true. Ganho estimado: **-50ms LCP**, melhora percepção (zero salto).

### Diagnóstico

[HomeContent.tsx:295-310](apps/frontend/src/components/HomeContent.tsx#L295) retorna um placeholder com altura fixa do header (16) e barras pulsantes que NÃO casam com o layout real. Isso causa hydration shift.

### Mudança

Substituir o placeholder pelo próprio layout real — o hero é puro CSS/HTML, não precisa esperar `isMounted`. O único motivo de `isMounted` é o `ThemeProvider` (que já lida com isso via `suppressHydrationWarning` no `<html>`).

```tsx
// ANTES (linhas 183-188)
const [isMounted, setIsMounted] = useState(false);

useEffect(() => {
  setIsMounted(true);
}, []);

// DEPOIS — remover completamente o state e o effect

// ANTES (linhas 294-310)
// SSR placeholder
if (!isMounted) {
  return (
    <div className="min-h-screen flex flex-col">
      <div className="border-b border-border-default bg-card/80 h-16" />
      <main className="flex-1">
        <section className="py-12 sm:py-20 px-4">
          <div className="max-w-4xl mx-auto text-center">
            <div className="h-14 bg-elevated rounded-lg mb-6 animate-pulse" />
            <div className="h-6 bg-elevated rounded-lg max-w-2xl mx-auto mb-8 animate-pulse" />
          </div>
        </section>
      </main>
      <div className="border-t border-border-default bg-card h-32" />
    </div>
  );
}

// DEPOIS — remover o bloco inteiro
```

### Atenção
- `HeroBackground` já usa `dynamic({ ssr: false })` então não causa mismatch
- `ThemeToggle` no Header usa `useTheme()` que pode retornar `undefined` no primeiro render — verificar se já tem `suppressHydrationWarning` ou tratamento
- Se houver problema de hydration depois de remover, manter `isMounted` mas trocar o placeholder pelo MESMO JSX do return final (não um esqueleto diferente)

### Verificação
- View source da página deve mostrar o h1 inline (não placeholder)
- Lighthouse não deve reportar "Avoid Layout Shifts"

**Commit:** `perf(home): remover placeholder SSR para evitar layout shift`

---

## Fase 3 — Pausar shader durante hidratação (P1)

**Objetivo:** liberar GPU/main thread durante os primeiros ~800ms para a hidratação acontecer mais rápido. Ganho estimado: **-100~150ms TBT**.

### Mudança em [ShaderMesh.tsx:18-25](apps/frontend/src/components/ShaderMesh.tsx#L18)

```tsx
// ANTES
export default function ShaderMesh({ palette, className }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(true);
  const [dpr, setDpr] = useState<number>(1);

  useEffect(() => {
    setDpr(getCappedDpr());
  }, []);

// DEPOIS
export default function ShaderMesh({ palette, className }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(true);
  const [dpr, setDpr] = useState<number>(1);
  const [hasWarmedUp, setHasWarmedUp] = useState(false);

  useEffect(() => {
    setDpr(getCappedDpr());

    // Pausa shader por 800ms para liberar main thread durante hidratação
    const idleCb = ('requestIdleCallback' in window)
      ? window.requestIdleCallback(() => setHasWarmedUp(true), { timeout: 1000 })
      : window.setTimeout(() => setHasWarmedUp(true), 800);

    return () => {
      if ('cancelIdleCallback' in window && typeof idleCb === 'number') {
        window.cancelIdleCallback(idleCb);
      } else if (typeof idleCb === 'number') {
        window.clearTimeout(idleCb);
      }
    };
  }, []);
```

E em [ShaderMesh.tsx:58](apps/frontend/src/components/ShaderMesh.tsx#L58):

```tsx
// ANTES
speed={isVisible ? 0.15 : 0}

// DEPOIS
speed={isVisible && hasWarmedUp ? 0.15 : 0}
```

### Atenção
- Durante os primeiros 800ms o shader ainda renderiza mas estático (sem animação) — usuário vê o gradiente, só não vê o movimento
- O fallback CSS já está visível durante o lazy-load do ShaderMesh, então a transição é suave
- TypeScript pode reclamar do tipo de `idleCb` — usar `ReturnType<typeof requestIdleCallback> | number` ou cast

### Verificação
- DevTools Performance: gravar 3s a partir do load — main thread deve estar mais limpa entre 0-800ms
- Shader deve começar a animar imperceptivelmente ~800ms após o load

**Commit:** `perf(shader): adiar animação WebGL em 800ms para liberar hidratação`

---

## Fase 4 — `optimizePackageImports` para motion e lucide-react (P1)

**Objetivo:** tree-shaking mais agressivo para libs com barrel exports. Ganho estimado: **-50~100ms TBT**, **-5~15KB bundle**.

### Mudança em [apps/frontend/next.config.js](apps/frontend/next.config.js)

```js
// ANTES
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001',
  },
};

// DEPOIS
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    optimizePackageImports: ['motion', 'lucide-react', 'next-themes'],
  },
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001',
  },
};
```

### Verificação
- `ANALYZE=true npm run build` — o chunk de `motion` deve aparecer menor no treemap
- First Load JS de `/` deve cair entre 5-15KB
- Verificar que animações continuam funcionando (smoke test no idle hero)

**Commit:** `perf(next): ativar optimizePackageImports para libs com barrel exports`

---

## Fase 5 — Preload da fonte do hero (P1)

**Objetivo:** Fraunces 600 (h1) começar a baixar paralelo ao HTML, não esperar o CSS. Ganho estimado: **-100~200ms LCP**.

### Mudança em [apps/frontend/src/app/layout.tsx](apps/frontend/src/app/layout.tsx)

`next/font/google` já gera preload automaticamente para o weight padrão (400). Mas o h1 do hero usa weight 600 do Fraunces. Verificar o output do build:

```bash
grep -r "fraunces" apps/frontend/.next/server/app/page.html | grep preload
```

Se Fraunces 600 NÃO estiver no preload automático, adicionar manualmente:

```tsx
// Em layout.tsx, após o import do fraunces (linha 13-19)

// Mudar configuração do Fraunces para garantir preload de 600
const fraunces = Fraunces({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  style: ['normal', 'italic'],
  display: 'swap',
  variable: '--font-fraunces',
  preload: true,  // ← já é true por default, mas explicitar
  adjustFontFallback: 'Times New Roman',  // ← reduz CLS via fallback metric matching
});
```

> **Nota:** `next/font` usa `font-display: swap` por padrão. Para o LCP ideal, vale considerar `display: 'optional'` para o Fraunces — se a fonte não baixar em ~100ms, usa fallback. Mas isso degrada brand consistency. Decidir conforme prioridade.

### Verificação
- View Source da página: deve haver `<link rel="preload" as="font" href="/_next/static/media/fraunces-...woff2">` no `<head>`
- DevTools Network: a fonte deve carregar em paralelo com o HTML, não bloqueada

**Commit:** `perf(font): garantir preload do Fraunces 600 para o h1 do hero`

---

## Fase 6 — Lazy load de Features/FAQ/Footer (P2)

**Objetivo:** componentes abaixo do fold não devem competir por main thread durante o LCP. Ganho estimado: **-50~100ms TBT**.

### Mudança em [HomeContent.tsx:33-42](apps/frontend/src/components/HomeContent.tsx#L33) (imports)

```tsx
// ANTES
import { Header } from './Header';
import { FileUpload } from './FileUpload';
import { Results } from './Results';
import { Features } from './Features';
import { Footer } from './Footer';

// DEPOIS
import dynamic from 'next/dynamic';
import { Header } from './Header';
import { FileUpload } from './FileUpload';
import { Results } from './Results';

const Features = dynamic(() => import('./Features').then((m) => ({ default: m.Features })), {
  loading: () => <div className="py-20" />,
});

const Footer = dynamic(() => import('./Footer').then((m) => ({ default: m.Footer })), {
  loading: () => <div className="h-32" />,
});
```

### Atenção
- `Features` e `Footer` viram async — verificar se há `'use client'` em ambos
- Se houver SEO concern com Footer (links importantes pro Google), manter Footer síncrono e só lazy-load Features

### Verificação
- View Source: Features e Footer NÃO devem aparecer no HTML inicial
- Scroll para baixo: Features deve carregar suavemente (loading state visível por <100ms)

**Commit:** `perf(home): lazy-load Features e Footer abaixo do fold`

---

## Fase 7 — Medição final + atualização do relatório (P0)

**Objetivo:** verificar que as métricas melhoraram. Documentar resultados.

### Passos

1. Servidor produção:
   ```bash
   cd apps/frontend && NODE_TLS_REJECT_UNAUTHORIZED=0 npm run build
   NODE_TLS_REJECT_UNAUTHORIZED=0 npm run start -- -p 3100 &
   ```

2. Rodar Lighthouse (3 runs, tirar média):
   ```powershell
   cd "c:\Users\Wilian\Desktop\faculdade\Projeto cartão verificação de dividas\cancelai"
   $env:NODE_TLS_REJECT_UNAUTHORIZED = "0"
   npx lighthouse http://localhost:3100 --only-categories=performance --output=json --output-path=.\docs\audits\lighthouse-after-fix.json "--chrome-flags=--headless --no-sandbox --disable-gpu"
   ```

3. Extrair métricas (mesmo script PowerShell usado no baseline):
   ```powershell
   $lh = Get-Content .\docs\audits\lighthouse-after-fix.json | ConvertFrom-Json
   Write-Output "Score: $([math]::Round($lh.categories.performance.score * 100))/100"
   Write-Output "FCP: $($lh.audits.'first-contentful-paint'.displayValue)"
   Write-Output "LCP: $($lh.audits.'largest-contentful-paint'.displayValue)"
   Write-Output "TBT: $($lh.audits.'total-blocking-time'.displayValue)"
   Write-Output "CLS: $($lh.audits.'cumulative-layout-shift'.displayValue)"
   ```

4. Atualizar [docs/audits/PERFORMANCE.md](docs/audits/PERFORMANCE.md) com seção "Após correções (2026-05-13)" mostrando antes/depois.

5. Atualizar threshold no `.lighthouserc.json` se atingiu a meta:
   ```json
   "categories:performance": ["error", { "minScore": 0.9 }],
   "largest-contentful-paint": ["error", { "maxNumericValue": 2500 }],
   "total-blocking-time": ["error", { "maxNumericValue": 200 }]
   ```

**Commit:** `docs(perf): registrar métricas após otimização do hero`

---

## Ordem de execução recomendada

Sequencial — cada fase é um commit. Após cada fase:
1. `npm run typecheck` (não deve quebrar)
2. `npm run lint` (não deve quebrar)
3. `cd apps/backend && npx vitest run` (testes do backend, frontend não tem)
4. Quick smoke test visual no `npm run dev`

Não pular fases. Não fazer commits combinados. Se uma fase quebrar o build, descobrir por que antes de seguir.

## Estimativa de tempo

- Fase 1: 5 min (mudança trivial)
- Fase 2: 15 min (remover state + verificar se algo dependia de `isMounted`)
- Fase 3: 15 min (timeout + cleanup)
- Fase 4: 5 min (1 linha no config)
- Fase 5: 10 min (verificar se preload está OK, possivelmente nada a fazer)
- Fase 6: 20 min (lazy load + verificar `'use client'`)
- Fase 7: 15 min (Lighthouse + atualizar docs)

**Total: ~85 min**

## Riscos

| Risco | Mitigação |
|-------|-----------|
| Remover `isMounted` quebra hydration | Manter como fallback se aparecer warning no console |
| `optimizePackageImports` quebra import de motion | Build vai falhar — reverter o config |
| `dynamic` em Features quebra animações de scroll-reveal | Testar manualmente; pode precisar passar `ssr: true` |
| Fraunces preload aumenta TTFB | Improvável — preload é não-bloqueante |

## Pós-implementação

Se ainda não bateu LCP <2.5s após todas as fases:
- Investigar se a fonte Fraunces tem variant SVG/woff2 maior que esperado
- Considerar `font-display: optional` para a fonte do h1
- Avaliar trocar Fraunces por Playfair Display ou Lora (menores)

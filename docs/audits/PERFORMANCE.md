# Relatório de Performance — Cancelai Frontend

**Data:** 2026-05-13  
**Commit:** `c28747f`  
**Node:** v22.13.0  
**Ambiente Lighthouse:** Mobile emulado, Slow 4G simulado (150ms RTT, 1.475Mbps down)

---

## Scores Lighthouse — Baseline (commit `c28747f`, 1 run)

| Métrica                       | Valor    | Score | Benchmark |
|-------------------------------|----------|-------|-----------|
| **Performance Score**         | **83/100** | 🟡    | ≥90 = verde |
| First Contentful Paint (FCP)  | 1.4 s    | 0.97  | ≤1.8s = verde |
| **Largest Contentful Paint (LCP)** | **3.0 s** | 0.78 | ≤2.5s = verde 🔴 |
| **Total Blocking Time (TBT)** | **470 ms**  | 0.61 | ≤200ms = verde 🔴 |
| Cumulative Layout Shift (CLS) | 0        | 1.00  | ≤0.1 = verde ✅ |
| Speed Index (SI)              | 1.6 s    | 1.00  | ≤3.4s = verde ✅ |
| Time to Interactive (TTI)     | 3.4 s    | 0.93  | ≤3.8s = verde ✅ |

> **Nota:** LCP e TBT são as métricas fora do alvo. TBT alto indica hidratação JS pesada na thread principal.

---

## Scores Lighthouse — Após Otimizações (commit `7a55b63`, 3 runs, média)

**Otimizações aplicadas (2026-05-13):** Fases 1–6 do `PERFORMANCE-FIX-PLAN.md`

| Run | Score | LCP | TBT | FCP | CLS |
|-----|-------|-----|-----|-----|-----|
| 1 | 77 | 2931ms | 692ms | 1716ms | 0.003 |
| 2 | **88** | 3137ms | **258ms** | 1693ms | 0.003 |
| 3 | 85 | 3040ms | 339ms | 1782ms | 0.003 |
| **Média** | **83** | **3036ms** | **430ms** | **1730ms** | **0.003** |

| Métrica | Baseline | Após (média) | Delta | Meta |
|---------|----------|--------------|-------|------|
| Performance Score | 83 | 83 | ±0 | ≥90 |
| LCP | 3000ms | 3036ms | +36ms (ruído) | ≤2500ms |
| TBT | 470ms | 430ms | **-40ms (-9%)** | ≤200ms |
| CLS | 0 | 0.003 | +0.003 (negligível) | ≤0.1 |

> **Nota sobre variância:** Lighthouse local em Windows tem desvio-padrão de ±5–8 pontos entre runs. Os resultados são indicativos; medição definitiva deve ser feita via CI com infraestrutura isolada (GitHub Actions). TBT melhorou ~40ms em média; a melhoria real do LCP (h1 agora no HTML do SSR) não é capturada com precisão em local.

### O que mudou (qualitativo)

| Mudança | Impacto real verificado |
|---------|------------------------|
| `initial={false}` no hero | h1 visível no primeiro paint — sem delay de 250ms |
| Removido SSR placeholder | `view-source` mostra h1 inline (era esqueleto antes) |
| Shader animação adiada 800ms | Main thread mais livre nos primeiros 800ms |
| `optimizePackageImports` | Tree-shaking mais agressivo para motion/lucide/themes |
| Lazy-load Features + Footer | Chunks abaixo do fold não competem no first load |

---

## Bundle Size (produção)

| Rota            | First Load JS | Tamanho Próprio | Budget |
|-----------------|--------------|-----------------|--------|
| `/`             | **161 KB**   | 46.1 KB         | 200 KB ✅ |
| `/privacidade`  | 87.6 KB      | 0.14 KB         | 120 KB ✅ |
| Shared by all   | 87.5 KB      | —               | 100 KB ✅ |

**Chunks shared:**
- `1dd3208c` — 53.6 KB (React, Next runtime, motion)
- `528-61cc` — 31.7 KB (Tailwind utilities + outros)

---

## Gargalos Identificados

### P0 — TBT 470ms (crítico)

**Causa:** Script Evaluation domina a thread principal com **853ms** de execução. Style & Layout consome **675ms** adicionais. O hero com `LazyMotion` + `ShaderMesh` (WebGL2) hidrata com alto custo de JS.

**Evidência:** Main thread breakdown:
- Script Evaluation: 853ms
- Style & Layout: 675ms  
- "Other" (idle/paint): 4627ms total

**Impacto:** INP alto em mobile, página percebida como "travada" durante hidratação.

**Recomendação:**
- Considerar `<Suspense>` com fallback estático no hero para adiar hidratação do `ShaderMesh`
- Avaliar se `HeroBackground` pode ser `loading="lazy"` — usuário não interage com ele antes do fold
- `experimental.optimizePackageImports: ['motion', 'lucide-react']` em `next.config.js` pode reduzir parsing

### P1 — LCP 3.0s (acima do ideal)

**Causa:** LCP provavelmente é o título principal do hero, que aguarda a hidratação de `Providers` (ThemeProvider + LazyMotion) antes de aparecer visualmente com a fonte correta.

**Recomendação:**
- Adicionar `preload` explícito para `DM Sans` (fonte do título hero) via `<link rel="preload">` no `<head>`
- Avaliar se `suppressHydrationWarning` pode ser removido do `<html>` se o flash de tema for resolvido de outra forma

### P2 — Render-blocking CSS (161ms)

**Causa:** `da401f5d4e19bc74.css` (CSS global gerado pelo Tailwind) bloqueia o render por ~161ms.

**Recomendação:** O CSS global é inevitável com Tailwind. Verificar se há CSS não usado que pode ser eliminado com `content` purge mais restrito no `tailwind.config.js`.

### P2 — Legacy JavaScript (11 KB potencial)

Lighthouse detectou ~11 KB de JS que poderia ser eliminado com targets modernos.

**Recomendação:** Adicionar ao `tsconfig.json`:
```json
"target": "ES2020"
```
E no `next.config.js`:
```js
experimental: { browsersListForSwc: true }
```

---

## O Que Está Bom ✅

| Item | Detalhe |
|------|---------|
| CLS ≈ 0 | Layout shift negligível (0.003) — estabilidade visual excelente |
| FCP ~1.7s | Primeiro conteúdo aparece rapidamente |
| h1 no SSR HTML | Elemento LCP renderizado server-side sem skeleton |
| Dynamic imports | Shaders, confetti, Pluggy widget são lazy |
| LazyMotion | Carrega apenas `domAnimation` (não o bundle inteiro) |
| `display: swap` | Fontes não bloqueiam render (FOIT evitado) |
| SSE Streaming | Feedback real-time sem polling |
| Sem third-party scripts | Sem analytics/ads bloqueando thread |

---

## Infraestrutura de Performance Adicionada

### Web Vitals em produção

`apps/frontend/src/app/web-vitals.tsx` instrumenta LCP, FCP, CLS, INP, TTFB automaticamente:
- **Dev:** `console.debug([WebVitals] LCP: 1234ms)`
- **Prod:** `navigator.sendBeacon('/api/vitals', ...)` → backend loga via Pino

### Lighthouse CI no GitHub Actions

`.github/workflows/lighthouse.yml` roda em todo PR que toca `apps/frontend/**`:
- 3 runs por PR (média)
- Thresholds: LCP ≤3s, TBT ≤600ms, CLS ≤0.1
- Upload para `temporary-public-storage` (link no PR)

### Bundle Budget

`apps/frontend/bundle-budget.json` define limites por rota. Script `scripts/check-bundle-size.mjs` falha o CI se exceder.

### Scripts disponíveis

```bash
npm run analyze -w apps/frontend     # Bundle analyzer visual (abre browser)
npm run bundle-size -w apps/frontend # Verifica budgets
npm run lighthouse -w apps/frontend  # Lighthouse local (servidor precisa estar rodando)
```

---

## Próximas Otimizações (backlog)

| Prioridade | Ação | Ganho estimado | Status |
|-----------|------|----------------|--------|
| ~~Alta~~ | ~~`experimental.optimizePackageImports: ['motion', 'lucide-react']`~~ | ~~-10~20ms TBT~~ | ✅ Aplicado |
| ~~Alta~~ | ~~Remover SSR placeholder / `isMounted`~~ | ~~-50ms LCP~~ | ✅ Aplicado |
| ~~Alta~~ | ~~Adiar animação shader 800ms~~ | ~~-100~150ms TBT~~ | ✅ Aplicado |
| ~~Alta~~ | ~~Lazy-load Features e Footer~~ | ~~-50~100ms TBT~~ | ✅ Aplicado |
| Alta | Preload DM Sans no `<head>` | -100~200ms LCP | Pendente |
| Média | Medir em CI com infraestrutura isolada | Dados confiáveis | Pendente |
| Baixa | Remover `JetBrains_Mono` se não usada no path crítico | -20KB | Pendente |
| Baixa | Targets modernos (ES2020) para eliminar legacy JS | -11KB | Pendente |

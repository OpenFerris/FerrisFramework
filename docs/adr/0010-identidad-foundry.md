# ADR 0010 — Identidad visual Ferris Foundry

- Estado: aceptado
- Fecha: 2026-11-28
- Relacionado: ADR 0003, ADR 0005

## Contexto

Solid UI llegó con el preset Vega: una paleta neutra, el rail claro y la misma
geometría que cualquier producto shadcn. Es una base correcta, pero el Desk se
leía como un scaffold: el rail no anclaba la navegación, el papel y las tarjetas
no tenían jerarquía y el escritorio quedaba como una cuadrícula suelta sobre un
fondo vacío.

El Desk es una herramienta de operaciones para gente que pasa el día entre
documentos. Necesita una identidad propia y, sobre todo, una navegación que se
lea de un vistazo en desktop y en móvil.

## Decisión

**Ferris Foundry**: papel de porcelana, tinta grafito y cobre oxidado. El rail es
la pieza oscura que ancla la navegación; el área de trabajo es clara y quieta,
con una retícula técnica muy tenue. La tipografía es Inter (la que ya trae el
preset), con títulos de peso 650 y tracking negativo; los datos numéricos usan
cifras tabulares.

- **Paleta.** Los nombres de token no cambian; los valores sí. `--background`,
  `--card`, `--foreground`, `--primary` (cobre), `--sidebar` (tinta) y la
  familia de estado viven en `tokens.css` y se repiten al principio de
  `app.css`, después de `solid-ui.css`, porque el preset generado escribe sus
  valores en un `:root` posterior.
- **Temas built-in.** `light`/`dark` se pintan con los tokens CSS; el feed
  `/api/themes` sigue existiendo para `ferris-web` y para temas registrados por
  apps. El cliente Solid no inyecta las variables de los built-ins (ADR 0005),
  solo las de un tema de app.
- **Superficie.** El shell usa una retícula de puntos, el top bar es translúcido
  con blur, las tarjetas tienen radio 1rem y una sombra de papel, y el rail
  oscuro conserva el ancho de 16rem.
- **Móvil.** La barra inferior es una píldora oscura flotante sobre el viewport
  seguro; los controles mantienen 40 px de objetivo táctil.
- **Paridad.** `parity-audit.mjs` comprueba que **todos los nombres** del
  catálogo Leptos existen en el Solid; los valores pueden diferir de forma
  intencional y se informan como overrides. La paridad estructural y de
  comportamiento no cambia.

## Consecuencias

- El Desk deja de ser visualmente idéntico a Vega; sigue usando las primitivas y
  la API de Solid UI.
- Un tema de app puede seguir sustituyendo cualquier token; el built-in no
  inyecta una segunda paleta que pise la CSS.
- El contraste, los estados de foco, `prefers-reduced-motion` y las metas
  táctiles siguen siendo parte de la definición de terminado.
- `ferris-web` conserva su paleta de referencia para la auditoría de paridad;
  no se toca desde este ADR.

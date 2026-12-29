# Kolmado

App para colmados: cliente (`/colmado/#tienda`), dueño (`/colmado/#panel`) y delivery (`/delivery/`).

- Servidor: `src/worker.js` (Cloudflare Workers). Datos en D1 (`kolmado`, ver `migrations/`). El KV `TIENDAS` solo se lee para traer datos viejos.
- `main` se publica solo en kolmado.kapicua.company.
- Demo sin servidor: `/colmado/?n=Nombre&z=Sector`. Todo queda en el navegador.
- Colmado nuevo: añadirlo en `REG` (`src/worker.js`) y en `public/colmados.json`, y crear su PIN en la tabla `cuentas` de D1 (`inicial=1`).
- Nunca poner un PIN ni su hash en este repositorio.

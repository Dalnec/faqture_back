# faqture_back

## Conciliación de comprobantes

Compara, por empresa y rango de fechas (hasta 31 días), lo vendido (Zenda, Flizzy, Farma) con FAQTURE y con el PRO 8, y consulta en SUNAT las diferencias. SUNAT decide quién tiene razón. **Solo lee e informa**: no cambia el estado de ningún comprobante. Código en `src/libs/reconciliation/`; pantalla en `/reconciliation`, solo para administradores.

- **PRO 8:** se lee con `SELECT` por el túnel SSH existente, en una sesión de solo lectura. No usa `notifyError`, porque ese aviso desactiva el envío automático de la empresa si su base no existe.
- **Sistemas de venta:** cada uno se registra con `POST /documents/:tenant/reconciliation-source` y el mismo token con el que emite (`system`, `baseUrl`, `token`, `ruc`, `instanceId`). También se agregan a mano en la pestaña Fuentes. Sin ninguno, se compara FAQTURE con el PRO.
- **Si una fuente falla, falla la conciliación:** no se reportan faltantes falsos.
- **Los tokens de lectura se guardan cifrados** con una clave derivada de `JWT_SECRET`. Si ese secreto cambia, hay que volver a escribirlos.

**Despliegue:** ejecute `database/patch_reconciliation.sql` antes de publicar el backend (solo crea tablas `reconciliation_*`) y publique después el front.

**Pruebas:** `npm test`. El recorrido completo necesita además una base PostgreSQL vacía cuyo nombre termine en `_test`: `TEST_PG_URL=postgres://usuario@127.0.0.1:5432/conciliacion_test npm test`.

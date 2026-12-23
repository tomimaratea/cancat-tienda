# CRM de comercios

Código de la página «CRM comercios AMBA». Es una página de Claude (artifact) sin servidor propio: los datos y los permisos los maneja el almacenamiento de la página. Lo que está en `pagina/` es lo que se publica, sin compilar.

| Archivo | Qué hace |
| --- | --- |
| `pagina/index.html` | Embudo, lista, filtros y ficha |
| `pagina/administracion.js` | Pantallas de «Administración de base de comercios» |
| `pagina/compras.js` | Pestaña «Compras»: importes por año de cada cliente y total |
| `pagina/nucleo.js` | Reglas sin pantalla: leer CSV/XLSX, duplicados, protección, plan de cada operación |
| `pagina/almacen.js` | Copias, versiones, cambio atómico y auditoría |
| `pagina/fflate.js` | Librería para abrir y crear XLSX (MIT) |

`prospectos.json` (la lista original, con datos de contacto) no está en el repositorio. Se publica junto a la página y se usa solo hasta la primera operación masiva; después manda la versión guardada en `base/actual`. **Cambiar `prospectos.json` después de eso no tiene efecto: hay que importar.**

## Cómo se guarda

La lista completa se escribe como una versión nueva (`versiones/{v}`), se relee para comprobarla y recién entonces `base/actual` pasa a apuntarla. Ese cambio es una sola escritura, así que la base queda en la versión vieja o en la nueva, nunca a medias. El seguimiento (`crm/{id}`) y las altas a mano (`extra/{id}`) no se tocan en ninguna operación masiva.

El estado comercial (`ec`: compra, sincompra, inactivo, nunca) es un dato de la lista y se importa como «Estado comercial». Si se cambia en la ficha queda en `crm/{id}.ec` y manda sobre el de la lista. No es la etapa del embudo.

Las compras están solo en `ventas/actual`, con lectura de administradores. **Los importes no van en los archivos publicados, en la lista, en las copias, en las exportaciones ni en este repositorio.** Son por cliente: un cliente con varios locales tiene una sola fila y no se reparte. El formato está al principio de `pagina/compras.js`.

Permisos que hay que declarar al publicar:

```json
{"db": {"rules": [
  {"path": "", "read": "interact", "write": "interact"},
  {"path": "base", "read": "interact", "write": "admin"},
  {"path": "versiones", "read": "interact", "write": "admin"},
  {"path": "copias", "read": "admin", "write": "admin"},
  {"path": "operaciones", "read": "admin", "write": "admin"},
  {"path": "bloqueo", "read": "admin", "write": "admin"},
  {"path": "ventas", "read": "admin", "write": "admin"}]},
 "user": {"scopes": ["profile"]}, "downloads": true}
```

## Pruebas

```
npm test                 # reglas y guardado, sin dependencias
npm run test:pantallas   # recorrido en navegador; requiere Playwright
```

Usan datos ficticios y un almacenamiento en memoria: nunca se conectan a la base real.

# Modelos incluidos en la aplicación

Cada archivo `<num>.json` contiene un modelo completo (geometría, nombre,
cartón y miniatura si existe). Estos archivos se guardan en Git y se deben
incluir al hacer commit y push del proyecto.

La app de escritorio guarda los modelos nuevos aquí cuando se ejecuta desde
el proyecto, `dist`, `src-tauri/target/release` o la carpeta que contiene este
proyecto. Recupera también los modelos antiguos de los datos locales del usuario
al cargar la biblioteca, sin reemplazar archivos distintos con el mismo ID.
Los conflictos y errores de copia se muestran al usuario.

Fuera del proyecto utiliza una carpeta `model-library` junto al ejecutable.
Para transportar esos modelos hay que copiar también esa carpeta. Para
integrarlos en futuras compilaciones, copia sus JSON en esta carpeta del
repositorio. El ejecutable ya compilado no se modifica a sí mismo.

`npm run build`, `npm test` y la compilación de escritorio generan
`assets/user-models.js` a partir de estos JSON. Se verifica cada modelo; un
archivo dañado impide compilar, en vez de desaparecer silenciosamente.
El servidor local también guarda aquí y regenera el catálogo al añadir modelos.
Abrir el HTML directamente solo permite guardar en ese navegador y muestra
un aviso al hacerlo.

Los tres JSON iniciales se recuperaron de la biblioteca local existente.
No se realizan commits ni subidas a GitHub automáticamente.

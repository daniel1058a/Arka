# Historial de versiones

## 2.0.0 · Arka

- Arka adopta el símbolo rosa-violeta definitivo en la barra lateral, el favicon y los recursos de Windows. La interfaz usa la paleta ciruela y tema oscuro fijo. Las preferencias heredadas de tema se resuelven a oscuro.
- Los favoritos de series se editan desde la ficha. Las tarjetas de series favoritas muestran un corazón rosa informativo. Producto, ejecutable e instalador se identifican como Arka 2.0.0. Se conservan `com.mylist.desktop`, SQLite 10 y los contratos existentes de datos y respaldos.
- Auditoría visual transversal de Midnight Lavender en vistas, diálogos, menús, estados especiales, temas, idiomas, foco y movimiento reducido; se conservan las composiciones y funcionalidades aprobadas.
- Las cuadrículas de Biblioteca y Enlaces mantienen su DOM y acciones completos, pero difieren layout y pintura fuera de pantalla en bibliotecas grandes mediante CSS nativo compatible con WebView2. No se añadieron dependencias ni se alteraron IPC, SQLite o respaldos.
- Exportaciones, mensajes y nombres sugeridos de archivos usan Arka; las versiones de npm y su lockfile coinciden en 2.0.0 sin cambios de dependencias. README con cuatro capturas reales de la biblioteca.

## 1.2.0 · Candidata local

- Vista global de Enlaces con portadas locales, favoritos individuales, filtros combinables, orden manual y gestión del enlace original. Las URL ya registradas requieren confirmación.
- Seguimiento de una visualización actual por contenido. Se retiran el historial y el contador de visualizaciones. Estadísticas conserva los episodios del progreso actual y los demás indicadores.
- Esquema SQLite 9 con copia preventiva del esquema anterior antes de migrar. Los ZIP anteriores conservan la compatibilidad. El CSV añade una columna de enlaces en JSON.

- Tras evaluar la candidata, el usuario decidió retirar Showcase y la búsqueda universal con `Ctrl+K`. Biblioteca conserva su carrusel de banners y su búsqueda de series y contenidos con filtros y orden.
- Dashboard de estadísticas de distribución asimétrica con los mismos indicadores, filtros, gráficos y ranking, adaptado a los temas claro y oscuro.
- Diagnóstico local de SQLite, originales, caché, espacio utilizado y último respaldo registrado. Regeneración de variantes faltantes o dañadas después de confirmar.
- Se conservan el formato ZIP y el directorio de datos de MyList 1.1.0.

## 1.1.0 · Candidata local

- Icono oficial del onigiri con fondo transparente en la interfaz, el ejecutable y el instalador de Windows.
- Variantes de imagen generadas a demanda para catálogo, fichas y banners, con originales intactos y caché local regenerable.
- Respaldos ZIP con originales y restauración compatible con los ZIP anteriores que incluían miniaturas.
- Banner de inicio adaptable en Biblioteca con hasta diez series distintas elegidas al azar por sesión, indicadores para ventanas estrechas, fundido cruzado, precarga del siguiente banner y navegación hacia las fichas.
- Imagen de banner independiente por serie con previsualización de recorte, encuadre en dos ejes y resolución visible.
- Esquema SQLite 8 y respaldos ZIP con los originales de los banners y sus encuadres.
- Enlaces HTTPS por contenido con nombre, categoría reutilizable, edición, borrado confirmado y orden manual.
- Administración de categorías de enlaces con recuentos de uso, renombrado y reasignación al eliminar una categoría en uso.
- Acceso contextual desde las tarjetas y listado en el detalle del contenido, con apertura en el navegador predeterminado.
- Calificaciones localizadas con una estrella en tarjetas de contenidos y portadas del catálogo. La ficha principal de la serie conserva las cinco estrellas.
- Esquema SQLite 7, respaldos ZIP que incluyen enlaces y categorías, y restauración compatible con los respaldos de 1.0.0.
- Evaluación de carga de imágenes en catálogos sintéticos de 100, 300 y 500 series. Se conserva la carga diferida nativa de WebView2.

## 1.0.0 · 2026-11-21

- Biblioteca local de series y contenidos con portadas, imágenes panorámicas, favoritos, géneros y categorías administrables.
- Búsqueda por títulos, filtros combinables, orden de catálogo configurable y pestañas con detalle y orden manual de contenidos.
- Seguimiento de episodios, estados, calificaciones, fechas e historial de revisualizaciones. Vistas de Continuar viendo y estadísticas con gráficos y ranking.
- Interfaz en español e inglés, con temas claro y oscuro y tres tamaños de portada.
- Respaldos ZIP completos, restauración con copia preventiva, cinco copias automáticas y exportaciones CSV y Markdown.
- Instalador MyList para Windows x64 con icono provisional, accesos directos, desinstalador y WebView2 Evergreen incluido. SQLite conserva el esquema 6 y la ubicación y el identificador usados durante el desarrollo.

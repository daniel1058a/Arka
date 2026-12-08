<p align="center"><img src="src-tauri/icons/icon.png" width="96" alt="Logo de Arka"></p>
<h1 align="center">Arka</h1>
<p align="center">Tu biblioteca personal de series, anime y colecciones para Windows.</p>

Arka reúne tu catálogo, progreso y enlaces en una aplicación de escritorio. Funciona sin conexión, sin cuentas y con SQLite local: tus datos permanecen en tu equipo.

![Biblioteca de Arka en tema oscuro](docs/screenshots/biblioteca.jpg)

## Funcionalidades

- Biblioteca con banners, favoritos, búsqueda, filtros combinables y tamaños de portada.
- Fichas de series con panorama, descripción, géneros y contenidos ordenables.
- Seguimiento de episodios, estados, fechas, calificaciones y opiniones.
- Continuar viendo y estadísticas interactivas.
- Enlaces por contenido y biblioteca global con categorías, favoritos y recientes.
- Español e inglés, tema oscuro, navegación con teclado y movimiento reducido.
- Respaldos ZIP con verificación y copia preventiva al restaurar; exportaciones CSV y Markdown.

## Galería

| Fichas de series | Contenidos |
| --- | --- |
| ![Ficha de serie](docs/screenshots/serie.jpg) | ![Detalle de contenido](docs/screenshots/contenido.jpg) |

![Biblioteca de enlaces](docs/screenshots/enlaces.jpg)

## Instalación

Windows 10/11 de 64 bits. Descarga `Arka_2.0.0_x64-setup.exe` desde [la release v2.0.0](https://github.com/daniel1058a/Arka/releases/tag/v2.0.0) y ejecuta el instalador por usuario. Incluye WebView2 Evergreen para instalación sin conexión. El paquete no tiene firma digital.

Si ya usas MyList, cierra la aplicación y guarda un respaldo ZIP antes de instalar Arka. El identificador y la carpeta de datos se conservan: `%APPDATA%\com.mylist.desktop`. El nuevo instalador usa el nombre Arka; conserva la instalación anterior hasta comprobar tu biblioteca. No ejecutes ambas a la vez.

## Stack

Tauri 2 · React 19 · TypeScript estricto · Vite · Rust · SQLite. Interfaz y comandos IPC tipados, migraciones versionadas y consultas parametrizadas. Sin servidor HTTP en producción ni servicios externos.

## Desarrollo

Requiere Node.js `^22.13.0` o `>=24`, Rust estable MSVC, Visual Studio Build Tools con C++ y Windows SDK, y WebView2.

```powershell
npm.cmd ci
npm.cmd run tauri dev
```

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

Para generar el ejecutable y el instalador en una sola compilación:

```powershell
npm.cmd run tauri build -- --bundles nsis --no-sign --ci -- --locked
Copy-Item src-tauri/target/release/Arka.exe src-tauri/target/release/mylist.exe -Force
```

El ejecutable principal es `src-tauri/target/release/Arka.exe`; la copia `mylist.exe` mantiene la ruta de entrega local. El instalador queda en `src-tauri/target/release/bundle/nsis/`. No se incluyen bibliotecas, imágenes originales, bases ni respaldos en este repositorio; las capturas son vistas seleccionadas de la aplicación.

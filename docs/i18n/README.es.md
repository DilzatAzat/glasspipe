<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/hero-light.svg">
  <img alt="Glasspipe — Entiende cómo funciona un repositorio, señala qué cambiar y revisa el diff" src="../../docs/assets/hero-light.svg" width="100%">
</picture>

<br />

[English](../../README.md) &nbsp;|&nbsp; [简体中文](../../README_zh.md) &nbsp;|&nbsp; [繁體中文](README.zh-TW.md) &nbsp;|&nbsp; [日本語](README.ja.md) &nbsp;|&nbsp; [한국어](README.ko.md) &nbsp;|&nbsp; **Español**

<br />

[![Version](https://img.shields.io/badge/v1.4-2056C9?style=flat-square)](../../docs/CONTRACT.md)
[![Node](https://img.shields.io/badge/Node-%3E%3D20.19-087254?style=flat-square)](../../cli/package.json)
[![MCP](https://img.shields.io/badge/MCP_%2B_MCP_Apps-ui%3A%2F%2F-7145B4?style=flat-square)](../../docs/CONTRACT.md#10-v14-step-3--ai-client-native-embedding-mcp-apps--ui)
[![License](https://img.shields.io/badge/License-MIT-475569?style=flat-square)](https://github.com/DilzatAzat/glasspipe)

<p align="center">
  <a href="#inicio-rápido">Inicio rápido</a> ·
  <a href="#capturas">Capturas</a> ·
  <a href="#dónde-funciona">Dónde funciona</a> ·
  <a href="#instalación">Instalación</a> ·
  <a href="#conectar-un-cliente-de-ia">Conectar IA</a> ·
  <a href="#flujos-habituales">Flujos</a> ·
  <a href="#referencia">Referencia</a> ·
  <a href="#desarrollo">Desarrollo</a>
</p>

</div>

---

Glasspipe mantiene un mapa interactivo de tu repositorio vinculado a líneas reales de código fuente. Muestra cómo recorre el usuario la aplicación (incluyendo cada rama y mensaje de error), cómo se conectan los módulos y servicios, y qué parte del proyecto está modificando tu agente de IA en este momento.

Glasspipe se integra directamente en las herramientas que ya usas: como **extensión de VS Code / Cursor**, **plugin MCP y MCP Apps** para Claude / Codex / Antigravity y **cliente de terminal** (`glasspipe tui`). No necesita una ventana de navegador aparte ni API keys adicionales de LLM, lee el repositorio en modo solo lectura y guarda su estado en `~/.glasspipe/` sin añadir archivos a tu proyecto.

---

<h2 id="inicio-rápido">Inicio rápido: 3 pasos, con sincronización en vivo</h2>

```bash
# 1. Instala la CLI (Node.js 20.19+ y Git)
git clone https://github.com/DilzatAzat/glasspipe.git && cd glasspipe
npm run install:all && npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1) && npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"

# 2. Añade MCP + Skill + hooks de sincronización a tus clientes de IA y reinícialos
glasspipe setup

# 3. En tu proyecto: comprueba la conexión y abre el mapa
cd /path/to/your/project
glasspipe doctor
glasspipe tui
```

Tras estos tres pasos, el mapa y el código quedan conectados en ambos sentidos (hooks: Codex CLI, Claude Code y Antigravity; Cursor: solo MCP + Skill):
- **Cambia el código → se actualiza el mapa.** La primera vez que un turno de la IA deja una desviación nueva, el hook `Stop` hace que la misma IA ejecute `check_drift` y corrija esas tarjetas antes de devolverte el control. Solo revisa el código y actualiza el mapa; nunca cambia el código de la aplicación.
- **Marcas el mapa → la IA lo ve.** Un cambio que dejas en una tarjeta (`REQ-01`) se adjunta a tu siguiente mensaje como referencia. La IA sigue haciendo lo que pides y solo reclama una solicitud cuando se lo pides, p. ej. *"处理 REQ-01"*.

`glasspipe doctor` comprueba la configuración. La sincronización también necesita el servicio en marcha, un mapa del proyecto y un cliente conectado; Codex pide aprobar los hooks nuevos al iniciarse por primera vez. Las tarjetas desfasadas se señalan en todas las superficies (`源码缺失` / `源码已变`) y `glasspipe drift` las lista. Si actualizas desde una versión anterior, empieza con `glasspipe setup --dry-run`. Guía completa: **[Live Sync](../guides/live-sync.md)** ([中文](../guides/zh/live-sync.md)).

---

<h2 id="capturas">Capturas</h2>

### 1. Dentro de VS Code / Cursor (barra lateral `.vsix`)
Vive en la barra de actividad junto a tu editor. Abre cualquier nodo para revisar su explicación, las líneas afectadas y pulsar **Abrir en el editor** para saltar a la línea exacta en el código, o registra solicitudes y revisa `git diff` sin salir del IDE.

<p align="center">
  <img src="../../docs/assets/preview-vscode.png" alt="Barra lateral de Glasspipe en VS Code y Cursor saltando directo a una línea de código" width="100%" />
</p>

### 2. Dentro de Claude / Chat de IA (MCP Apps `ui://`)
En clientes compatibles con MCP Apps (Claude Desktop, Cursor, VS Code Chat), invocar `show_glasspipe` incrusta `ui://glasspipe/viewer` directamente en la conversación, sincronizado con el tema claro/oscuro y con un botón en cada nodo para enviarlo de vuelta al chat.

<p align="center">
  <img src="../../docs/assets/preview-claude-chat.png" alt="Vista MCP Apps de Glasspipe integrada dentro de una conversación de IA" width="100%" />
</p>

### 3. Dentro de la Terminal (`glasspipe tui`)
Muestra la arquitectura, los árboles de flujo y las ejecuciones de agentes dentro de un panel de terminal (Ghostty / tmux), con soporte para ratón, rueda de desplazamiento, flechas de navegación y paneles modales para código fuente (`v`), `git diff` (`g`), solicitudes de cambio (`r`) y búsqueda (`/`).

<p align="center">
  <img src="../../docs/assets/preview-tui.png" alt="Glasspipe TUI 2D ejecutándose en tmux" width="100%" />
</p>

### Tres vistas conectadas (detalle a lienzo completo)

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Flujos de usuario y ramas de error</strong><br />
      <sub>Parte de una acción real del usuario y se despliega en resultados exitosos, mensajes de error, ramas de guarda y líneas exactas de código.</sub>
      <br /><br />
      <img src="../../docs/assets/preview-journey.png" alt="Árbol de flujo de usuario con ramas de error" width="100%" />
    </td>
    <td width="50%" valign="top">
      <strong>Arquitectura del sistema</strong><br />
      <sub>Módulos ordenados de izquierda a derecha por capa, con flechas de llamada/despliegue, subflujos <code>+N</code> y tarjetas planificadas.</sub>
      <br /><br />
      <img src="../../docs/assets/preview-arch.png" alt="Mapa ortogonal de arquitectura del sistema" width="100%" />
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>Ejecuciones de agentes y scripts</strong><br />
      <sub>Agrupa comandos y llamadas de herramientas en fases legibles (explorar, implementar, verificar) y módulos afectados; los pasos detallados permanecen plegados por defecto.</sub>
      <br /><br />
      <img src="../../docs/assets/preview-work.png" alt="Fases de trabajo y módulos afectados" width="100%" />
    </td>
  </tr>
</table>

---

<h2 id="dónde-funciona">Dónde funciona</h2>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/assets/surfaces-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="../../docs/assets/surfaces-light.svg">
  <img alt="Núcleo de Glasspipe conectado a terminal TUI, barra lateral IDE y MCP Apps" src="../../docs/assets/surfaces-light.svg" width="100%">
</picture>
</div>

<br />

| Interfaz | Ideal si usas | Qué puedes hacer ahí | Cómo abrirla |
|---|---|---|---|
| **TUI en Terminal** | tmux, Ghostty, Claude Code, Codex CLI | Explorar vistas 2D de arquitectura/flujo/trabajo con ratón o flechas, ver código (`v`) y `git diff` (`g`), encolar cambios (`r`), aprobar/reabrir (`a`/`x`), buscar (`/`) | `glasspipe tui` |
| **Barra lateral IDE** | VS Code (`^1.85`), Cursor | Seguir el espacio de trabajo o elegir carpeta en multi-root, saltar a la línea exacta en el editor, enviar solicitudes, revisar `git diff` y reescanear | Instalar `extensions/vscode/glasspipe-1.3.0.vsix` |
| **MCP Apps (`ui://`)** | Claude Desktop, Cursor, VS Code Chat | Renderizar `ui://glasspipe/viewer` (`text/html;profile=mcp-app`) dentro del chat con sincronización de tema claro/oscuro y botón para enviar al chat (`ui/message`), sin peticiones externas desde el iframe | Herramienta MCP `show_glasspipe` |
| **Navegador** *(opcional)* | Revisión a pantalla completa o comparar repositorios | Un proyecto por pestaña (`/?project=<id>`), búsqueda `⌘K`, reproducción de ejecuciones | `glasspipe` |

### Guías paso a paso (English / 简体中文)
- **[Live Sync: configuración en 3 pasos](../guides/live-sync.md)** ([中文](../guides/zh/live-sync.md))
- **[TUI 2D en terminal y tmux de 4 paneles](../guides/terminal-tui.md)** ([中文](../guides/zh/terminal-tui.md))
- **[Barra lateral de VS Code y Cursor (.vsix)](../guides/ide-sidebar.md)** ([中文](../guides/zh/ide-sidebar.md))
- **[Vista en línea MCP Apps (`ui://`)](../guides/mcp-apps.md)** ([中文](../guides/zh/mcp-apps.md))
- **[Conectar clientes de IA (`glasspipe setup` y plugins)](../guides/ai-clients.md)** ([中文](../guides/zh/ai-clients.md))
- **[Cuatro flujos diarios paso a paso](../guides/workflows.md)** ([中文](../guides/zh/workflows.md))

### Límites prácticos
- **Sin ensuciar el repositorio**: Mapas, solicitudes y ejecuciones se guardan en `~/.glasspipe/projects/<id>/`. Nunca se crea `.pipeline/` dentro del proyecto.
- **Sandbox de solo lectura**: La vista de código y `git diff` permanecen dentro de la raíz del proyecto y bloquean `..`, enlaces simbólicos externos, `.env*`, `.pem` y `.key`. Los secretos en registros de ejecución se ocultan antes de guardarse.
- **Sin API keys adicionales**: Glasspipe nunca llama a un LLM externo; extrae rutas, puntos de entrada y textos de error directamente del código y trabaja a través del cliente de IA que ya conectes por MCP.

---

<h2 id="instalación">Instalación</h2>

Requiere Node.js `20.19+` (o `22.12+`) y Git.

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all
npm run build:release
TGZ=$(npm pack ./cli --pack-destination /tmp | tail -n 1)
npm install -g "/tmp/$TGZ" && rm -f "/tmp/$TGZ"
```

Ejecútalo en cualquier repositorio:

```bash
cd /path/to/your/project

glasspipe tui           # TUI 2D interactiva en la terminal actual
glasspipe tui --once    # Imprime un único fotograma y sale (útil para scripts)
glasspipe               # Opcional: abrir en navegador
glasspipe doctor        # Comprobar servicio, clientes y el mapa de este proyecto
glasspipe drift         # Listar tarjetas que ya no coinciden con el código
glasspipe status        # Comprobar si está activo
glasspipe stop          # Detener el motor compartido de forma limpia
```

Si trabajas en tmux con agentes CLI, un diseño de 4 paneles funciona muy bien: agente principal arriba a la izquierda (65% alto), `glasspipe tui` abajo a la izquierda (35% alto), y Claude Code / Codex apilados a la derecha (50% cada uno). Pulsa `Ctrl-b z` en el panel de Glasspipe para ampliarlo a pantalla completa cuando necesites inspeccionar un diagrama grande.

---

<h2 id="conectar-un-cliente-de-ia">Conectar un cliente de IA</h2>

### Opción 1: `glasspipe setup` (recomendada)
`glasspipe setup` detecta los clientes instalados y añade el servidor MCP, la Skill y los hooks de sincronización editando solo archivos de configuración **de usuario**. Conserva el formato JSONC/TOML y los hooks existentes, omite entradas idénticas, no sobrescribe configuraciones en conflicto e imprime la ruta de un recibo para `--undo`. Después reinicia los clientes y ejecuta `glasspipe doctor`.

```bash
glasspipe setup --dry-run                       # Previsualizar cambios sin escribir
# Elige una:
glasspipe setup                                 #   MCP + Skill + hooks de sincronización (por defecto)
glasspipe setup --no-hooks                      #   Solo MCP y Skill (no elimina hooks ya instalados)
# Opcional:
glasspipe setup --client codex,claude,cursor,agy  # solo algunos clientes
glasspipe setup --undo /path/to/receipt.json    # Revertir entradas no modificadas
glasspipe doctor                                # Comprobar servicio, clientes y el mapa de este proyecto
```

| Cliente | Configuración MCP | Directorio de Skill | Hooks de sincronización |
|---|---|---|---|
| **Codex CLI** | `${CODEX_HOME:-~/.codex}/config.toml` | `~/.agents/skills/glasspipe/` | `${CODEX_HOME:-~/.codex}/hooks.json` |
| **Claude Code** | `~/.claude.json` | `~/.claude/skills/glasspipe/` | `~/.claude/settings.json` |
| **Cursor** | `~/.cursor/mcp.json` | `~/.cursor/skills/glasspipe/` | — |
| **Antigravity** | `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills/glasspipe/` | `~/.gemini/config/hooks.json` |
| **Claude Desktop / otros** | Comando stdio `glasspipe`, args `["mcp"]` | Compatible con `show_glasspipe` y `ui://glasspipe/viewer` | — |

### Opción 2: Marketplaces de plugins
*(Usa `glasspipe setup` o un paquete de plugin por cliente, no ambos, para evitar registros duplicados.)*

```bash
# Codex
codex plugin marketplace add https://github.com/DilzatAzat/glasspipe
codex plugin add glasspipe@glasspipe-tools

# Claude Code
claude plugin marketplace add https://github.com/DilzatAzat/glasspipe
claude plugin install glasspipe@glasspipe-tools
```

En **Antigravity**, instala desde `plugins/antigravity/glasspipe/` (`agy plugin validate --strict ./plugins/antigravity/glasspipe`).

### Opción 3: Extensión de VS Code / Cursor (`.vsix`)
```bash
npm run package:vscode
code --install-extension extensions/vscode/glasspipe-1.3.0.vsix
# Cursor: cursor --install-extension extensions/vscode/glasspipe-1.3.0.vsix
```

---

<h2 id="flujos-habituales">Flujos habituales</h2>

### Entender un repositorio desconocido
Pídele a tu cliente de IA:
> "Mapea la arquitectura y los flujos principales de este proyecto en Glasspipe."

El agente llama a `get_cold_start_context` para obtener puntos de entrada y mensajes de error sin recorrer todo el repositorio, genera los tableros de **Flujos de usuario** y **Arquitectura**, y ejecuta `check_drift` para comprobar que cada tarjeta apunta a código real. En clientes con MCP Apps, di *"Muéstrame el mapa de Glasspipe de este proyecto"* para abrirlo dentro de la conversación.

### Diseñar antes de escribir código
> "Usa Glasspipe para esbozar primero los módulos y ramas de error de [función X]. Todavía no escribas código."

El agente crea tarjetas discontinuas `planned` sin código asociado. Revisad juntos la estructura en el mapa; cuando el código se implemente y se enlace, las tarjetas pasarán a estado activo.

### Señalar una rama para modificar y revisar el diff
1. Selecciona un nodo o un mensaje de error en la TUI (`r`), la barra lateral del IDE, MCP Apps o el navegador.
2. Describe el cambio deseado y envíalo a la cola (en MCP Apps también puedes enviarlo directamente al chat).
3. En cualquier cliente conectado di *"Atiende el cambio que marqué en Glasspipe"* (o ejecuta `/glasspipe:glasspipe_next`).
4. El agente reclama la solicitud (`REQ-01`), modifica solo ese alcance, actualiza el mapa e informa. Revisa el `git diff` en la tarjeta y aprueba (`a`) o pide ajustes (`x`).

### Seguir ejecuciones de agentes o pruebas propias
Las sesiones de **Claude Code** y **Codex CLI** se detectan automáticamente y se agrupan por fases y módulos afectados. Para tus propias pruebas E2E o scripts, reporta ejecuciones mediante MCP (`start_run` / `record_span` / `finish_run`) o HTTP:

```bash
INFO=$(glasspipe --no-open --json)
BASE=$(jq -er '.url | split("/?")[0]' <<<"$INFO")
PROJECT=$(jq -er '.project_id | @uri' <<<"$INFO")

RUN=$(curl -fsS -X POST "$BASE/api/runs?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"harness":"E2E Suite","title":"Import Flow Regression"}' | jq -er '.run.id | @uri')
curl -fsS -X POST "$BASE/api/runs/$RUN/spans?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"tool_kind":"http","tool_name":"POST /api/import","title":"Check 404 handling","files":["src/routes/import.ts"]}'
curl -fsS -X POST "$BASE/api/runs/$RUN/finish?project_id=$PROJECT" -H 'Content-Type: application/json' \
  -d '{"status":"ok"}'
```

---

<h2 id="referencia">Referencia</h2>

<details>
<summary><strong>Recursos, prompts y herramientas MCP</strong></summary>

<br />

| Tipo | Nombre | Función |
|---|---|---|
| Resource | `ui://glasspipe/viewer` | Visor HTML autónomo de MCP Apps (`text/html;profile=mcp-app`) |
| Prompt | `map_project` | Mapear un repositorio existente (flujos de usuario + arquitectura) |
| Prompt | `design_blueprint` | Esbozar tableros `planned` antes de implementar |
| Prompt | `glasspipe_next` | Reclamar, implementar, sincronizar e informar sobre la siguiente solicitud |
| Tool | `show_glasspipe` | Abrir el visor MCP App en línea (`_meta.ui.resourceUri`) con resumen de texto |
| Tool | `resolve_project` | Resolver una ruta absoluta de espacio de trabajo en `project_id` y URL |
| Tool | `get_cold_start_context` | Devolver paquetes, puntos de entrada, errores y archivos frecuentes sin cubrir |
| Tool | `sync_pipeline` / `upsert_nodes` | Reemplazar o actualizar incrementalmente tableros, nodos, aristas y trazas |
| Tool | `check_drift` / `get_pipeline_context` | Verificar las tarjetas frente al código actual o leer el contexto completo |
| Tool | `delete_board` | Eliminar un tablero que ya no se necesita y limpiar los enlaces hacia él |
| Tool | `list_requests` / `claim_request` / `complete_request` | Listar, reclamar de forma atómica e informar sobre solicitudes en cola |
| Tool | `start_run` / `record_span` / `finish_run` / `list_runs` | Registrar o consultar ejecuciones estructuradas |
| Tool (solo app) | `glasspipe_app_read` / `glasspipe_app_mutate` | Herramientas de lectura/escritura con lista blanca (`visibility: ["app"]`) para el visor |

</details>

<details>
<summary><strong>Variables de entorno y endpoints HTTP / WebSocket</strong></summary>

<br />

| Variable | Por defecto | Descripción |
|---|---|---|
| `PORT` / `GLASSPIPE_PORT` | `3100` | Puerto local compartido por Web, REST, WebSocket y MCP |
| `PIPELINE_STATE_DIR` | `~/.glasspipe` | Directorio para mapas, solicitudes, ejecuciones y recibos |
| `PIPELINE_WATCH` | `1` | Pon `0` para desactivar la observación de archivos y sesiones locales |
| `GLASSPIPE_DEV_ORIGINS` | *(vacío)* | Lista explícita de orígenes permitidos en desarrollo (sin comodines) |

Las rutas de proyecto aceptan `?project_id=<encoded>` (`GET /api/boards`, `GET /api/search`, `GET /api/file`, `GET /api/diff`, `POST /api/requests`, `WS /ws?project_id=<id>`). Especificación completa en [docs/CONTRACT.md](../../docs/CONTRACT.md).

</details>

---

<h2 id="desarrollo">Desarrollo</h2>

```bash
git clone https://github.com/DilzatAzat/glasspipe.git
cd glasspipe
npm run install:all

./start.sh /path/to/your/project   # Modo desarrollo local
npm run build:release              # Compilar server, web, cli y visor MCP App único
npm run test:mcp-app               # MCP Apps servidor/stdio (7) + cliente (31)
npm run test:tui-canvas            # Motor de lienzo y diseño 2D TUI (13)
npm run test:tui                   # Pruebas de TUI, PTY, ratón SGR y servidor en vivo (31)
npm run test:vscode                # Puente de extensión VS Code / Cursor y VSIX (83)
npm run test:plugins               # Validación de plugins de Codex, Claude Code y Antigravity
npm run test:v13                   # Aislamiento del demonio, CLI y setup (284)
npm run test:live-sync             # Hooks de sincronización, setup, drift y doctor (63)
```

```text
glasspipe/
├── server/              # Servidor local (REST, WS, MCP, ui:// MCP Apps, escáner)
├── cli/                 # CLI (`glasspipe`, `tui`, `setup`, proxy stdio `mcp`, TUI 2D)
├── web/                 # Interfaz React/XYFlow (navegador, barra lateral IDE, cliente MCP App)
├── extensions/vscode/   # Extensión de barra lateral para VS Code / Cursor (.vsix)
├── plugins/             # Paquetes de plugins para Codex, Claude Code y Antigravity
├── skills/glasspipe/    # Instrucciones SKILL.md para agentes conectados
└── docs/                # PRODUCT_VISION.md, CONTRACT.md y recursos del README
```

### Documentación y Licencia
- [Visión del producto](../../docs/PRODUCT_VISION.md)
- [Contrato de interfaz](../../docs/CONTRACT.md)
- [Skill para agentes](../../skills/glasspipe/SKILL.md)
- [Guía de Live Sync](../guides/live-sync.md)
- Licencia: MIT

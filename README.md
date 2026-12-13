# BotStickers Plus

BotStickers con funciones de Dylux FG integradas. Misma infraestructura (Baileys, vinculación por QR o código,
límites de uso, cola de ffmpeg) y **sin sistema de actualizaciones**: el bot nunca busca ni pregunta por versiones nuevas.

Instalación y comandos: ver `LEEME.txt`. Escribe `#menu` en WhatsApp para ver la lista.

## Qué se agregó

| Archivo | Comandos |
|---|---|
| `plugins/admin.js` | `#kick #add #promote #demote #link #revoke #tagall #hidetag #grupo #setnombre #setdesc #eliminar #infogrupo` |
| `plugins/tx.js` | `.tx` (difusión a todos los grupos, solo dueño) |
| `plugins/descargas.js` | `#play #video #dl #tiktok #ig #fb #twitter #pinterest` |
| `plugins/imagenes.js` | `#imagen` (texto a imagen), `#img` (buscar imágenes) |
| `plugins/audios.js` | `#tts #tomp3 #toptt` |
| `plugins/menu.js` | `#menu` |
| `plugins/swebp.js` | `#swebp` (webp enviado como documento → sticker) |
| `plugins/enlinea.js` | `#enlinea on/off` (el bot se mantiene «en línea») |
| `plugins/logcanal.js` | `#logcanal on/off` (copia la consola al canal de WhatsApp) |
| `plugins/experimentales.js` | `#clima #traducir #wiki #ia #calc #qr #acortar #encuesta #sorteo #elegir #dado #moneda` |
| `plugins/recordatorio.js` | `#recordar`, `#recordatorios` (datos en `config/reminders.json`) |
| `plugins/bienvenida.js` | `#bienvenida on/off/texto` (datos en `config/welcome.json`) |
| `plugins/rstikers.js` | `#rstikers` (recopila stickers del grupo en paquetes de 60; datos en `stickerpacks/`) |
| `plugins/rendimiento.js` | `#rendimiento` (CPU, RAM, temperatura, acciones) |
| `plugins/subbot.js` | `#subbot`, `#subbots`, `#delsubbot` (sesiones en `subbots/`, máximo 5) |
| `plugins/top.js` | `#top` (ranking de uso, datos en `config/stats.json`) |
| `plugins/antilink.js` | `#antilink on/off` |
| `plugins/actividad.js` | `#actividad-on/off <ID>` (solo dueño) |
| `plugins/aviso.js` | `#aviso <ID> <mensaje>` (solo dueño) |
| `plugins/control.js` | `#actualizar #reiniciar #detener` (solo dueño) |

## Notas

- Descargas: usan `yt-dlp` (en Termux `start.sh` lo instala). Si YouTube lo bloquea: `pip install -U yt-dlp`.
  Si pide verificación, guarda tus cookies en `config/cookies.txt`.
- `#imagen` usa Pollinations (gratis, sin clave, ~1 imagen cada 15 s). Con clave propia: variable `POLLINATIONS_KEY`.
- `.tx` espera 3–6 s entre grupos para cuidar el número, y solo manda a grupos donde el bot puede escribir.
- Agregar un comando: crea `plugins/mi_plugin.js` (`command`, `aliases`, `handler`) y añade su nombre a la lista en `index.js`.
- `#actualizar` recarga `plugins/` y utilidades sin estado sin cerrar la sesión de WhatsApp. Cambios en `index.js`, `rateLimit` o `config/` necesitan `#reiniciar`.
- `#detener` sale con código 64: `start.sh`/`iniciar.bat` lo reconocen y no reabren el bot.
- Reconexión: cada 5 s, más un vigilante cada 15 s.

## v2.1
- Se quitó `#bio`. Nuevos: `#top`, `#antilink`, `#actividad-on/off`, `#aviso`, `#listgrupos` (ID fijo de 4 dígitos por grupo, guardado en `config/groupIds.json`).
- `.tx` y `#aviso todos` solo llegan a los grupos con actividad encendida.

## v2.2
- `#reiniciar` avisa en el mismo chat cuando el bot vuelve a conectarse. `#detener` muestra hora de inicio, fin y tiempo usado (zona horaria: `BOT_TIMEZONE`, por defecto `America/Bogota`).
- `.tx`, `#aviso`, `#actividad` y `#listgrupos` usan una lista de grupos compartida (`utils/groupList.js`): se precarga al conectar, reintenta si WhatsApp devuelve vacío y usa la última lista buena si falla.
- Subbots: cada uno es una sesión de Baileys dentro del mismo proceso (`utils/subbots.js`). Se reconectan solos al arrancar. Los dueños del bot principal también mandan en los subbots; la persona dueña del subbot no tiene permisos de dueño.

## v2.3
- `#mp3 <link>` baja una canción; con `all` baja álbumes, playlists y podcasts completos (`utils/collections.js`). Spotify no se descarga directo: se lee la lista y cada tema se busca en YouTube. Máximo por pedido: `MAX_TRACKS` (30) y 60 en total.
- Stickers: entrada de hasta 30MB (antes 10MB); si un video pesa más se usa solo el inicio (primeros 30MB). La duración no limita la entrada: el sticker usa el inicio (12 s miembros / 20 s dueño por defecto). Links no-YouTube: hasta 5 min.
- Textos fijos: `HEADER` de `aviso.js` = `*BOT AVISO PREVIEW*`; `PACK_NAME` = `BOT ANX CO` y `DEFAULT_PUBLISHER` = `ANX CO` en `stickers.js`.

## v2.4 (estabilidad)
- Corregido: el vigilante de reconexión abría un segundo socket mientras el primero esperaba el QR o el código, y dos sockets con la misma sesión hacen que WhatsApp la cierre (y el bot volvía a preguntar el método). Ahora el vigilante solo actúa si el socket ya se cerró, el socket anterior se cierra antes de abrir uno nuevo y el código 515 (reabrir tras vincular) reconecta en menos de 1 s.
- Si falla la vinculación se reintenta 2 veces con el mismo método antes de volver a preguntar.
- `bot.lock`: impide abrir dos copias del bot en la misma carpeta (código de salida 65).
- `#rstikers`: recopilación de stickers por grupo (`utils/stickerStore.js`).

## v2.5
- `#rstikers enviar <n> [número]` manda el paquete como paquete nativo de WhatsApp (`stickerPackMessage`, `utils/stickerPack.js`): ZIP sin comprimir (ícono + stickers por hash) cifrado con `WhatsApp Sticker Pack Keys`, miniatura JPEG con `WhatsApp Sticker Pack Thumbnail Keys` (misma clave de media), subida a `/mms/sticker-pack` y `/mms/thumbnail-sticker-pack`, y `relayMessage`. No requiere cambiar Baileys (7.0.0-rc14). Máximo 60 stickers por paquete.
- Se mantiene `zip` como respaldo y `sueltos` para mandar los stickers uno por uno.

## v2.6
- `#rstikers`: el bot ahora anota en segundo plano (solo datos, sin archivos) los stickers que ve en TODOS los grupos (`stickerpacks/<grupo>/seen.json`, hasta 1500 por grupo y 30 días; se desactiva con `RSTIKERS_PASSIVE=0`). Al ejecutar `#rstikers` se bajan los que aún no estaban guardados. Antes solo se guardaban los que llegaban con la recopilación ya activa.
- Los stickers de WhatsApp envueltos como `lottieStickerMessage` también se reconocen.
- Sin repetidos: se compara el contenido de la imagen (se ignoran EXIF/XMP/ICC, o sea nombre de paquete y autor) y, si lo tiene, el audio. Con y sin audio cuentan como distintos.
- El paquete nativo se llama `ANX BOT CO` (`ANX BOT CO 1`, `ANX BOT CO 2`… si hay varios) y la descripción es `Recopilado del grupo <nombre>`.
- Funciones experimentales: ver tabla. `#bienvenida` usa el evento `group-participants.update` (`utils/groupEvents.js`).

## v2.7 (arranque sin mensajes viejos)
- Los mensajes enviados con el bot apagado ya NO se procesan al arrancar. Antes el filtro de antigüedad solo valía para los mensajes tipo `append`; los acumulados que llegaban como `notify` se ejecutaban todos, llenaban la cola de envío y los comandos nuevos quedaban esperando detrás.
- Ahora el filtro vale para todos los mensajes: al arrancar solo se aceptan los de los últimos 15 s (`BOT_STARTUP_GRACE_S`). Se usa la hora de WhatsApp (`CB:success`), así que un reloj del equipo mal puesto no afecta.
- Si la conexión se corta menos de 2 minutos y vuelve, sí se procesa lo que llegó durante el corte (también en los subbots).
- Se quitó la barra «Cargando mensajes» (`utils/pendingProgress.js`).
- Seguro: si WhatsApp no termina de entregar lo acumulado en 15 s, se liberan los eventos retenidos para que los mensajes nuevos no esperen.
- Se integraron los plugins `swebp`, `enlinea`, `logcanal` y tu `menu.js` tal como los enviaste.

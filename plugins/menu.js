'use strict';

const TEXT = `*MENÚ DEL BOT*
> _Respuestas automáticas por el BOT ANX_

*Stickers*
• #s — foto/video a sticker (#s+a con sonido, #s "texto")
• #toimg — sticker a imagen
• #tomp4 — sticker animado a video
• #recortar [barras|blur] — video a 1:1
• #s-name "paquete" "autor" — cambia el nombre de un sticker
• #rstikers — recopila todos los stickers del grupo (con y sin audio) en paquetes de 60
  (#rstikers lista · enviar <n> = paquete nativo de WhatsApp · zip <n> · off) — solo admins
• #swebp — crea stikers a partir de archivos webp enviados a traves de documentos

*Descargas*
• #play <canción o link> — audio mp3
• #video <nombre o link> — video mp4
• #mp3 <link> — una canción a MP3
• #mp3 <link> all — álbum, playlist o podcast completo en MP3
  (YouTube, YouTube Music, SoundCloud, Spotify; también #album #playlist #podcast)
• #dl <link> — TikTok, Instagram, Facebook, X, Pinterest, YouTube
  (también #tiktok #ig #fb #twitter #pinterest)

*Imágenes*
• #imagen <descripción> — crea una imagen con IA
  (#imagen vertical ... / #imagen horizontal ...)
• #img <búsqueda> — busca imágenes (#img 3 gatos)

*Audios*
• #tts <texto> — texto a nota de voz (#tts -en hello)
• #tomp3 — audio/video a mp3 (responde al mensaje)
• #toptt — audio/video a nota de voz

*Estadísticas*
• #top — quién usa más el bot (#top 20, #top comandos)
• #rendimiento — CPU, RAM, temperatura y acciones del bot
• #id — diagnóstico (¿me reconoce como dueño?)

*Funciones experimentales* (usan servicios gratis de internet; pueden fallar)
• #clima <ciudad> — clima actual y próximos 3 días
• #traducir <idioma> <texto> — traduce (#traducir en hola)
• #wiki <tema> — resumen de Wikipedia
• #ia <pregunta> — asistente de IA
• #calc <operación> — calculadora (#calc 12*(3+4))
• #qr <texto o link> — crea un código QR
• #acortar <link> — acorta un enlace
• #recordar <tiempo> <texto> — recordatorio (#recordar 30m sacar la pizza) · #recordatorios
• #encuesta Pregunta | op1 | op2 — crea una encuesta
• #sorteo [n] — sortea entre los miembros del grupo
• #elegir a, b, c · #dado [caras] · #moneda
• #bienvenida on/off — saluda a quien entra al grupo (admins)

*Subbot* (por chat privado)
• #subbot <tu número> — vincula tu WhatsApp como bot con un código
• #subbot qr — vincular escaneando un QR
• #subbot salir — quita tu subbot

*Admin de grupo* (admins)
• #kick, #add, #promote, #demote
• #link, #revoke
• #tagall, #hidetag <mensaje>
• #grupo abrir / #grupo cerrar
• #setnombre, #setdesc, #eliminar, #infogrupo
• #antilink on/off — borra enlaces; 2 advertencias y a la 3.ª expulsa
  (no aplica a admins ni dueños; el bot debe ser admin)

*Dueño*
• #actualizar — carga cambios sin perder la conexión
• #reiniciar — reinicia el bot (avisa cuando vuelve)
• #detener — apaga el bot
• .tx <mensaje> — envía a todos los grupos
• #listgrupos — grupos con su ID de 4 dígitos
• #actividad-on/off <ID|todos> — en qué grupos funciona el bot
• #aviso <ID> <mensaje> — comunicado a un grupo (#aviso todos ...)
• #subbots — lista de subbots · #delsubbot <número>
• #grupos on/off, #privado on/off, #limite on/off
• #paquete, #duracion
• #logcanal on/off — permite/prohibe compartir el log del bot en el canal
• #enlinea on/off - Muestra el estado del bot a los demas

*CONSOLA DEL BOT - https://whatsapp.com/channel/0029VbELSM8HFxPAIXjmI800*
*Desarrollado por AndreX CO*`;

module.exports = {
  command: '#menu',
  aliases: ['#ayuda', '#help', '#comandos'],
  handler: async (message, sock, reply) => reply(TEXT),
};

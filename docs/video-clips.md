# Clips de partido

## Laboratorio de la PWA

En una versión que incluya el laboratorio, abre **Inicio → Probar vídeo**. Esta ruta no modifica los partidos. Repite la prueba en Safari y en la aplicación instalada, siempre por HTTPS.

1. Pulsa **Probar MP4**. Comprueba que se mueve el balón, que el contador avanza y que aparecen diez segundos de H.264. Esta prueba usa una pista sintética silenciosa y no requiere compartir pantalla.
2. Descarga el archivo o usa Compartir antes de repetir. La prueba siguiente sustituye el resultado y al salir se libera la copia temporal.
3. Pulsa **Probar pantalla** si está habilitado. Comparte la ventana de Futsal Stats, mantén la pista completa en pantalla y comprueba que el resultado excluye los controles. Se solicita el audio del sistema. Evita notificaciones o conversaciones privadas. El indicador de audio verifica la presencia de una pista, no que sea audible.
4. Cancela el selector y repite. Cambia de aplicación durante otra captura y comprueba que se detiene. Prueba en ambas orientaciones y en pantalla dividida.
5. Introduce una URL de YouTube o RFAF TV en **Reproducción externa**. Verifica manualmente vídeo y sonido. El laboratorio desactiva la grabación mientras se muestra el reproductor externo. Exportar la pista de prueba no acredita que se pueda grabar una retransmisión.

Para registrar incidencias anota el modelo, la versión del sistema, Safari o PWA, la prueba elegida, el mensaje, la duración y si el archivo se abre en Fotos o Archivos.

## Uso en el banquillo

1. Activa **Vídeo del partido** al crear el encuentro. Mantén desactivada la opción si solo necesitas estadísticas.
2. Para obtener archivos en directo elige **Cámara**. En el directo, abre **Clips → Activar cámara**, concede permisos, comprueba el encuadre y espera a que indique que está lista. Cierra el panel sin detener la cámara. Usa una conexión segura y prueba el equipo antes del encuentro.
3. Pulsa **🎬 Clip 30 s** por cada jugada. Dos pulsaciones separadas por menos de 650 ms cuentan como una. El periodo y el tiempo restante quedan asociados a la marca aunque el cronómetro esté parado.
4. Abre **Clips** en directo o desde el detalle del histórico. Pulsa **Ver clip** para reproducir, repetir, cambiar la velocidad o exportar. Usa **Compartir → Guardar vídeo** si aparece en iPadOS, **Guardar en Archivos** o **Descargar MP4**. Comprueba la copia antes de borrar el clip o limpiar los datos de la PWA.

### Si la señal llega por YouTube

Introduce la URL del vídeo y la hora local a la que empieza el contenido. Se guarda el identificador de YouTube. Al omitir la hora se toma la creación del partido. El final estimado del fragmento en segundos es la hora de pulsación menos el inicio del vídeo menos el desfase. Si pulsas a las 19:01:05 viendo una emisión que empezó a las 19:00:00 con 5 segundos de retardo, el intervalo será del segundo 30 al 60. Si estás viendo la pista directamente, usa 0 y ajusta la hora inicial a la grabación. El reloj deportivo y sus pausas no intervienen.

La opción **Abrir en YouTube** pide la posición aproximada. Depende de la disponibilidad del vídeo y de la navegación temporal de la emisión. Para crear archivos selecciona una grabación propia autorizada en Clips, revisa **Final (s)** y pulsa **Generar MP4** en cada marca. Se puede hacer también con la fuente **Grabación local posterior**. El original se selecciona de nuevo tras cerrar la app. Para corregir un retraso variable ajusta el desfase en directo o el final de una marca antes de generar. Cambiar de fuente inicia una nueva referencia temporal y conserva las marcas anteriores.

## Viabilidad y alcance

| Fuente | Evaluación |
| --- | --- |
| Cámara local | Implementada. Necesita permisos, WebCodecs, H.264 y lectura de la pista de cámara. Audio AAC cuando es compatible. |
| Grabación aportada | Implementada. Recorte local con Mediabunny y los códecs del navegador. Se recomienda probar un MP4 H.264/AAC del equipo que va a grabar. |
| YouTube | Solo marcas. La [API IFrame](https://developers.google.com/youtube/iframe_api_reference) no entrega los fotogramas para recortar. Se respetan las [políticas de YouTube](https://developers.google.com/youtube/terms/developer-policies/). |
| Señal directa autorizada | Requeriría conocer el protocolo, autenticación, permisos de origen y duración de la ventana disponible. Una opción futura sería HLS con segmentos accesibles y marcas de tiempo fiables. |
| OBS | Puede grabar una copia local para el flujo anterior. Para recortar en directo desde otra máquina se necesitaría una salida privada, transporte y acceso seguro desde el iPad. |
| Servicio de recorte | Requeriría una entrada autorizada, búfer, autenticación por equipo, procesamiento, caducidad y descarga privada. Implicaría costes y aprobación previa. |

La [compatibilidad de captura de pantalla](https://caniuse.com/mdn-api_mediadevices_getdisplaymedia) varía según la versión. No se usa para extraer vídeo. [WebKit](https://webkit.org/blog/11353/mediarecorder-api/) documenta la grabación de flujos, pero disponer de MediaRecorder por sí solo no garantiza el recorte preciso, el acceso a un iframe o la disponibilidad de WebCodecs. Al [ocultarse la página](https://webkit.org/blog/8970/how-web-content-can-affect-power-usage/) se detiene la cámara y se descarta el búfer. Reactívala al volver. [Web Share](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share) requiere una acción del usuario. La app no escribe directamente en Fotos.

## Persistencia y operación

- Angular carga el motor bajo demanda. Abre la app y prueba la cámara con conexión antes de necesitarla offline. El service worker almacena los módulos de carga diferida tras el primer uso. Los marcadores no requieren descargar el motor.
- La cámara usa desfase cero y conserva 36 s de paquetes codificados, con 6 s de margen para fotogramas clave y latencia. A 3 Mbit/s de vídeo y 128 kbit/s de audio son aproximadamente 14 MB de datos, más memoria del navegador, conversiones y capturas pendientes. Se encolan las conversiones permitiendo solapamientos. Se comprueba que el navegador decodifica el primer fotograma y que la duración se desvía como máximo 150 ms por redondeo de fotogramas y audio. Sin historial suficiente queda la marca con un error.
- Dexie v10 incorpora video (configuración, marcas, favoritos y borrados) y clipFiles (Blob MP4 y miniatura). Borrar un partido local elimina ambos conjuntos. Un proceso interrumpido se recupera como error al abrir el partido. Es posible reintentar aportando el original. Si el dispositivo elimina los datos locales, no existe copia remota del vídeo.
- En modo cloud se requiere aplicar **database/migrations/0014_match_video.sql** después de 0013 en un entorno autorizado. La tabla usa permisos del equipo mediante RLS. El servicio de vídeo conserva cambios pendientes, reintenta al sincronizar el partido, recuperar conexión, volver al primer plano o pulsar Reintentar, y descarga metadatos al abrirlo. Los borrados prevalecen y el resto se ordena por fecha de actualización del dispositivo. Evita editar desde dispositivos con relojes desajustados. Los números son locales, la identidad compartida es el UUID. El servicio de estadísticas sigue su propia cola. No se crea ningún bucket ni se suben archivos.

## Validación reproducible

- Ejecutar `npm test -- --watch=false` y `npm run build`. Los tests usan IndexedDB simulada y un doble del cliente Supabase.
- Ejecutar `node tools/test-video-clips.mjs` en la raíz con Chrome instalado. Definir CHROME_PATH si hace falta. Usa dispositivos sintéticos, comprueba el inicio sin historial, espera más de 36 s, captura dos ventanas solapadas, recorta un archivo y verifica decodificación, códecs y duración.
- Pendiente en iPad físico tanto en Safari como en PWA instalada. Probar horizontal, vertical y pantalla dividida. Registrar eventos y clips durante un partido completo con pausas y descanso. Comprobar reloj, tiempos, temperatura, batería, almacenamiento, audio, orientación, reproducción lenta, exportación a Fotos y Archivos, modo avión, cambio de aplicación, cierre forzado y recuperación. Verificar el comportamiento al denegar cámara o micrófono.
- Pendiente en Supabase de pruebas. Aplicar la migración, comprobar lectura de un miembro, escritura de editor, rechazo de espectador y aislamiento entre equipos. Verificar en dos dispositivos el reintento tras desconexión, favoritos, borrado y ausencia de MP4 remoto.

# ⚖️💋 El Tribunal del Novio · Edición Cabaret VIP

Una PWA para despedidas de soltero. La **Tablet** sirve como estrado del Juez y los **celulares** de los invitados funcionan como controles. Usa Firebase Realtime Database para sincronizar todo en tiempo real.

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `index.html` | Estructura base, carga de librerías CDN y contenedores |
| `styles.css` | Estética Cabaret VIP: Terciopelo Nocturno (oscuro) y Champagne Claro, con animaciones |
| `app.js` | Toda la lógica del juego. **Pega tu `firebaseConfig` al inicio** |
| `manifest.json` | Hace la app instalable en la Tablet y los celulares |
| `sw.js` | Service Worker: abre sin conexión y nunca guarda en caché el tráfico de Firebase |
| `database.rules.json` | Reglas de seguridad listas para copiar y pegar |
| `firebase.json` | Configuración para publicar con Firebase Hosting (opcional) |
| `icons/` | Íconos PNG de 192 y 512 px, y uno *maskable* |

## Puesta en marcha (10 minutos)

1. Crea un proyecto en [console.firebase.google.com](https://console.firebase.google.com).
2. Ve a **Compilación → Realtime Database → Crear base de datos** (en modo bloqueado).
3. Ve a **Compilación → Authentication → Método de acceso** y activa **Anónimo**.
4. En **Realtime Database → Reglas**, pega todo el contenido de `database.rules.json` y pulsa **Publicar**.
5. Ve a **Configuración del proyecto → Tus apps → Web (</>)**, copia el `firebaseConfig` y pégalo al inicio de `app.js`. Comprueba que incluya `databaseURL`.
6. Publica la carpeta en un hosting con **HTTPS**, porque el Service Worker y el QR lo necesitan:
   ```bash
   npm i -g firebase-tools
   firebase login
   firebase use --add            # elige tu proyecto
   firebase deploy --only hosting,database
   ```
   También sirven Netlify, Vercel o GitHub Pages: solo hay que subir la carpeta.
7. Abre la URL en la Tablet, pulsa **📟 Abrir Estrado** y pide a los invitados que escaneen el QR.

> **Prueba local sin proyecto real:** ejecuta `firebase emulators:start --only database,auth --project demo-tribunal` y abre `http://localhost:8080/index.html?emu` (por ejemplo, sirviendo la carpeta con `npx http-server -p 8080`). El modo emulador solo se activa en localhost.

## Cómo se juega

1. **Lobby:** la Tablet muestra el PIN y el QR. Los jugadores se registran y el anfitrión toca 🤵 para marcar al Novio, que queda fuera de todos los sorteos.
2. **Fábrica (7:00):** todos, incluido el Novio, crean preguntas en 3 formatos (Sí/No, ¿Quién?, 0–9). Hay 25 sugerencias picantes: se puede tomar una al azar o elegirla de la lista.
3. **Rondas:**
   1. Se sortean Juez, Acusador y Defensor, excluyendo al Novio y al autor de la pregunta. Cada quien ve su rol en una carta 3D.
   2. El Juez toma la Tablet y pulsa **INICIAR EL JUICIO**.
   3. Votación con monitor de lentos de 30 s. Cuando se cumple el tiempo aparecen 🍺 *Mandar trago por lento* y ⏭️ *Forzar cierre*.
   4. Se elige un 🤫 Señuelo al azar.
   5. El Acusador y el Defensor ven solo las opciones A y B. La Tablet muestra además la respuesta correcta y el autor de la pregunta, ocultas bajo un difuminado: se tocan para verlas.
   6. Si se llama a un testigo hay un interrogatorio de 3 + 3 preguntas. Si el testigo es el autor de la pregunta, se ilumina **⚡ ¡Ninguna es correcta!**
   7. Se dicta la sentencia y la ronda se detiene. **No avanza sola.**
4. **Entre rondas:** 🔄 Otra ronda · ➕ Ajustar preguntas · 🛑 Terminar. Terminar pide doble confirmación y borra la sala por completo.
5. **Poderes del Juez** (barra fija): 🔨 Desacato, 🤫 Silencio de 6 s y 🍻 Receso. Desacato y Receso solo se levantan desde la Tablet.

### Decisiones de diseño que conviene conocer
- **El Juez y el autor de la pregunta no votan.** El Juez está en el estrado. El autor ya sabe la respuesta y empujaría la correcta al top 2.
- Los **candidatos a testigo** son todos menos el Juez, los dos abogados y el Novio. El autor sí puede ser testigo, para que exista el giro ⚡.
- **Desempates del top 2:** se resuelven al azar. Si la respuesta correcta no quedó en el top 2, ocupa el lugar de la Opción B (la regla de integridad).
- **Tabla de la vergüenza:** cuenta los tragos por sentencia, por lento y por desacato.
- **Extras para emergencias en la Tablet:** 🔁 *Volver a sortear roles*, por si el Juez no aparece, y ↩️ *Anular ronda*, por si un abogado se va. La pregunta regresa al banco.

---

## 🔒 Reglas de seguridad de Firebase

El archivo `database.rules.json` contiene la versión completa, lista para pegar. Lo que garantiza:

- **No se pueden listar salas:** `/salas` tiene `.read: false`. Solo se lee una sala sabiendo su PIN, y solo mientras está **activa** y sin caducar (18 h).
- **Crear una sala:** solo es posible si el PIN está libre o caducado. Nadie puede secuestrar una sala activa.
- **La Tablet (host):** es la única que cambia fases, sortea, cuenta votos, dicta sentencia o borra la sala.
- **Cada jugador:** solo escribe su propio registro y sus propias preguntas, y solo mientras la fábrica está abierta. No puede editarlas.
- **Votos y decisiones de escritura única:** un voto no se cambia. Solo se vota en fase de votación y si estás en la lista de votantes. Solo el Acusador elige A/B o llama testigo, solo el Defensor marca el turno 1, y el turno 2 exige que el 1 esté completo.
- **Datos ocultos:** el banco de preguntas con sus respuestas y los datos privados del Juez solo los lee la Tablet. Cada jugador lee únicamente su propio rol secreto.

Las 27 pruebas de reglas pasaron en el emulador oficial de Firebase. Entre ellas: listar salas está denegado, cambiar un voto está denegado, un voto tardío está denegado, leer el rol de otro jugador está denegado y borrar la sala solo lo puede hacer el host.

---

## 🧪 Auto-auditoría

### Condiciones de carrera
| Riesgo | Cómo se evita |
|---|---|
| Dos toques en "Forzar cierre" o una auto-cierre simultáneo | El cambio `votacion → contando` es un `runTransaction`. Solo una ejecución lo confirma. |
| Llega un voto justo cuando se cierra la votación | Las reglas solo aceptan votos con `fase === 'votacion'`. El conteo lee los votos **después** de cambiar la fase, así que lo que entra en el conteo es definitivo. |
| Se elige el Señuelo dos veces | El conteo y el Señuelo se calculan en una sola ejecución (`unaVez`) y se escriben en un `update` multiruta atómico. |
| El Juez pulsa ⚡ al mismo tiempo que el Acusador elige A/B | Ambas rutas usan una transacción sobre `ronda` que exige fase `deliberacion`/`interrogatorio`. Gana la primera y la otra se descarta. |
| El Acusador llama testigo y elige opción a la vez | Las reglas lo hacen mutuamente excluyente: `testigoId` requiere que no exista `eleccion`, y viceversa en deliberación. |
| Tragos sumados dos veces | Se suman en el mismo `update` atómico que pone `ronda/tragosAplicados = true`. Ese paso es idempotente. |
| Dos pestañas de la Tablet abiertas | Comparten el mismo usuario. Las transiciones de fase son transacciones, así que no se duplican pasos. *No probado en navegador.* |
| Colisión de PIN | Crear solo funciona si el PIN está libre (lo impone la regla). Si choca, se prueba otro, hasta 25 intentos. |
| Relojes desincronizados entre dispositivos | Todos usan `.info/serverTimeOffset` y marcas de tiempo absolutas. Las reglas usan `now` del servidor para cerrar la fábrica, con 15 s de gracia. |

### Pérdidas breves de conexión
- **Presencia por conexión:** cada dispositivo guarda una llave por conexión con `onDisconnect().remove()`. Si una conexión vieja "muere" tarde, solo borra su propia llave y nunca marca como desconectado a quien ya volvió. Así se evita el error clásico de `conectado: false` llegando tarde.
- **Gracia de 60 s:** un jugador que se cayó hace menos de un minuto sigue contando como votante.
- **Recargas:** el usuario anónimo y el PIN se guardan en el dispositivo. Al recargar, la Tablet o el celular se re-suscriben y pintan la pantalla correcta a partir de la base de datos. Esto se probó a mitad del juego con un celular y con la Tablet.
- **Escrituras sin conexión:** Firebase las encola y las envía al reconectar. Si para entonces la fase cambió, las reglas las rechazan y la app muestra un aviso de error. Las reglas impiden que corrompan el estado. *El aviso exacto no se probó en un celular real.*
- **Tablet caída:** los celulares muestran "El Estrado perdió la conexión" y esperan. Los congelamientos de Silencio y Trago por lento caducan solos en cada celular (usan `hasta`), así que nadie queda bloqueado aunque la Tablet no pueda limpiarlos.
- **Nada se queda bloqueado para siempre:** si faltan votantes, está el cierre forzado. Si falta el Juez, se puede volver a sortear. Si se va un abogado, se puede anular la ronda.
- **Borrado limpio:** primero se pone `activa: false`, con lo que los celulares pierden acceso y cancelan su presencia. 1.5 s después se borra el nodo. Las reglas exigen `nombre` en cada jugador, así que una escritura tardía de desconexión no puede recrear "fantasmas".

### Prueba de punta a punta realizada
Se usaron el emulador oficial de Firebase, Chrome sin interfaz, 1 Tablet y 6 celulares, con 4 rondas completas:
- Una ronda con testigo e interrogatorio.
- Una ronda con decisión directa.
- Una ronda con monitor de lentos (30 s), trago por lento y cierre forzado.
- Una ronda con testigo igual al autor y sentencia ⚡.

También se probaron los 3 poderes del Juez, la recarga de un celular y de la Tablet a mitad del juego, la reapertura de la fábrica y el borrado final. **No hubo errores en consola** y la sala quedó vacía (`null`) en la base de datos.

### Límites conocidos
- Un PIN de 4 dígitos se puede adivinar. Para una fiesta privada es aceptable, porque las salas caducan y no se pueden listar.
- El rol de los abogados es público durante la ronda (lo muestran las tarjetas), igual que en el juego físico. El Juez nunca aparece en la Tablet.
- iOS no soporta `navigator.vibrate`. Ahí el aviso es solo visual.

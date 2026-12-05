/* ==========================================================================
   EL TRIBUNAL DEL NOVIO · app.js
   PWA para despedida de soltero: Tablet = Estrado del Juez, Celulares = controles.

   Arquitectura (resumen para auditoría):
   - La TABLET es la única "autoridad" que cambia el estado del juego
     (fases, sorteo, conteo de votos, veredictos). Los celulares solo escriben
     sus propias entradas (registro, preguntas, voto, decisiones del abogado),
     y las Reglas de Seguridad las hacen de "escritura única" (write-once).
   - Toda transición de fase usa runTransaction(), así dos toques rápidos,
     dos pestañas de la tablet o una reconexión nunca duplican un paso.
   - Los tiempos (7:00, 30 s, 6 s) son marcas absolutas ajustadas con el
     reloj del servidor (.info/serverTimeOffset): todos ven el mismo reloj.
   - Si cualquier dispositivo se recarga o pierde conexión, al volver se
     re-suscribe y pinta la pantalla correcta a partir de lo que hay en la BD.
   ========================================================================== */

// ==========================================================================
// 1. PEGA AQUÍ TUS CREDENCIALES DE FIREBASE
//    Consola de Firebase → Configuración del proyecto → Tus apps → Web (</>)
//    IMPORTANTE: databaseURL es obligatorio (Realtime Database).
// ==========================================================================
const firebaseConfig = {
  apiKey: "AIzaSyCZG2D-tCZaGPr0WamhRc6mTlyjyXwHwYo",
  authDomain: "tribunal-despedida.firebaseapp.com",
  databaseURL: ["https://tribunal-despedida-default-rtdb", "firebaseio", "com"].join("."),
  projectId: "tribunal-despedida",
  storageBucket: "tribunal-despedida.firebasestorage.app",
  messagingSenderId: "1061075047558",
  appId: "1:1061075047558:web:7af865e831bc3043f7ad07",
  measurementId: "G-JD349TE7XC"
};
// ==========================================================================
// 2. SDK DE FIREBASE v10 (modular, vía CDN)
// ==========================================================================
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, signInAnonymously, onAuthStateChanged, connectAuthEmulator,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getDatabase, ref, set, update, get, push, remove, onValue, onDisconnect,
  runTransaction, serverTimestamp, connectDatabaseEmulator,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

// ==========================================================================
// 3. CONSTANTES DEL JUEGO
// ==========================================================================
const DURACION_FABRICA_MS = 7 * 60 * 1000;      // Fábrica de preguntas: 7:00
const LIMITE_VOTO_MS = 30 * 1000;               // Monitor de lentos: 30 s
const SILENCIO_MS = 6 * 1000;                   // ¡Silencio en la corte!: 6 s
const LENTOS_MS = 8 * 1000;                     // Congelado por "trago por lento"
const EXPIRA_SALA_MS = 18 * 60 * 60 * 1000;     // Una sala caduca a las 18 h
const GRACIA_RECONEXION_MS = 60 * 1000;         // Quien se cayó hace <60 s sigue contando como votante
const LS_SESION = 'tdn:sesion';
const LS_TEMA = 'tdn:tema';
const LS_MIS_PREGUNTAS = 'tdn:mis-preguntas:';

// Modo emulador SOLO en localhost con ?emu (para probar sin un proyecto real).
const USAR_EMULADOR = new URLSearchParams(location.search).has('emu')
  && ['localhost', '127.0.0.1'].includes(location.hostname);

const TEXTOS = {
  juez: '🔨 ERES EL JUEZ. Toma la Tablet y siéntate en el estrado',
  culpable: '🔥 ¡CULPABLE! El Novio y el Abogado Defensor FONDEAN su vaso',
  inocenteTestigo: '🛡️ ¡INOCENTE! El Abogado Acusador y el Testigo FONDEAN su vaso',
  inocente: '🛡️ ¡INOCENTE! El Abogado Acusador FONDEA su vaso',
  ninguna: '⚡ ¡NINGUNA ES CORRECTA! Todos fondean menos el Testigo',
  senuelo: '🤫 ¡SEÑUELO! Tómale a tu vaso con cara de culpable',
  silencio: '🤫 ¡SILENCIO EN LA CORTE! Todos le toman a su vaso',
  receso: '🚨 RECESO DE LA CORTE: Todos fondean su vaso y lo rellenan',
  desacato: (n) => `⚠️ ${n} HA SIDO ACUSADO DE DESACATO. El juicio no sigue hasta que le tome a su vaso`,
};

const TIPOS = {
  sino: { nombre: 'Sí / No', icono: '✅' },
  quien: { nombre: '¿Quién de los presentes?', icono: '👥' },
  escala: { nombre: 'Escala del 0 al 9', icono: '🔢' },
};

const ROLES = {
  juez: { titulo: 'EL JUEZ', icono: '🔨', objetivo: 'Toma la Tablet y siéntate en el estrado.' },
  acusador: { titulo: 'ABOGADO ACUSADOR', icono: '⚔️', objetivo: 'Haz que el Novio fondee.' },
  defensor: { titulo: 'ABOGADO DEFENSOR', icono: '🛡️', objetivo: 'Evita que el Novio tome.' },
  chismoso: { titulo: 'CHISMOSO DE LA CORTE', icono: '👀', objetivo: 'Observa, opina y prepárate: el Acusador podría llamarte como Testigo.' },
  novio: { titulo: 'EL NOVIO', icono: '🤵', objetivo: 'Hoy eres el acusado. No te tocan roles: vota… y reza.' },
};

// Banco de 25 sugerencias picantes (el jugador solo marca la respuesta correcta).
const BANCO_SUGERENCIAS = [
  { tipo: 'sino', texto: '¿El Novio le ha escrito a una ex estando ya con su pareja actual?' },
  { tipo: 'sino', texto: '¿El Novio ha sido infiel alguna vez?' },
  { tipo: 'sino', texto: '¿El Novio ha terminado una relación por mensaje de texto?' },
  { tipo: 'sino', texto: '¿El Novio ha despertado sin saber dónde estaba después de una fiesta?' },
  { tipo: 'sino', texto: '¿El Novio todavía guarda fotos de alguna ex?' },
  { tipo: 'sino', texto: '¿El Novio ha besado a dos personas distintas en la misma noche?' },
  { tipo: 'sino', texto: '¿El Novio ha stalkeado a una ex en redes durante el último mes?' },
  { tipo: 'sino', texto: '¿El Novio ha mentido sobre dónde estaba para irse de fiesta?' },
  { tipo: 'sino', texto: '¿El Novio ha tenido algo con alguien de su trabajo?' },
  { tipo: 'quien', texto: '¿Quién de los presentes conoce más secretos de las ex del Novio?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha tenido que cargar al Novio borracho?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha encubierto al Novio con su pareja?' },
  { tipo: 'quien', texto: '¿Quién de los presentes le presentó al Novio a alguna de sus ex?' },
  { tipo: 'quien', texto: '¿Quién de los presentes sería el primero en delatar al Novio?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha visto al Novio llorar por una ex?' },
  { tipo: 'quien', texto: '¿Quién de los presentes acompañó al Novio en su peor resaca?' },
  { tipo: 'quien', texto: '¿Quién de los presentes tiene la foto más comprometedora del Novio?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan celosa es la pareja del Novio?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿cuánto va a extrañar el Novio su vida de soltero?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan dramática fue la peor ruptura del Novio?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿cuántas ex le siguen escribiendo al Novio?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan mal se porta el Novio cuando sale sin su pareja?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿cuántas veces ha regresado el Novio con una ex?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan probable es que el Novio le escriba a una ex esta noche?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan buen mentiroso es el Novio con su pareja?' },
  // --- Segunda tanda: subidas de tono, para grupo de hombres (adultos) ---
  { tipo: 'sino', texto: '¿El Novio ha fingido una llamada de trabajo para escaparse con una ex?' },
  { tipo: 'sino', texto: '¿El Novio ha mandado un mensaje a la persona equivocada subido de tono?' },
  { tipo: 'sino', texto: '¿El Novio ha tenido una cita con dos personas el mismo día?' },
  { tipo: 'sino', texto: '¿El Novio ha coqueteado con la pareja de un amigo frente a él?' },
  { tipo: 'sino', texto: '¿El Novio ha hecho algo en un viaje que jamás le contará a su pareja?' },
  { tipo: 'sino', texto: '¿El Novio ha tenido una cita a ciegas que terminó en su casa?' },
  { tipo: 'sino', texto: '¿El Novio ha inventado una excusa de "me sentí mal" para salir con alguien más?' },
  { tipo: 'sino', texto: '¿El Novio ha sido visto en un lugar de ambiente que no mencionó?' },
  { tipo: 'quien', texto: '¿Quién de los presentes tiene la anécdota más vergonzosa en un hotel?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha tenido más citas con una misma persona sin que se enteren los demás?' },
  { tipo: 'quien', texto: '¿Quién de los presentes le ha mentido a su pareja para irse de fiesta esta semana?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha escrito el mensaje más atrevido de su vida a una ex?' },
  { tipo: 'quien', texto: '¿Quién de los presentes se ha quedado dormido en la casa de una cita?' },
  { tipo: 'quien', texto: '¿Quién de los presentes tiene el historial de citas más largo del grupo?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha sido bloqueado por una ex y sabe por qué?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha tenido una cita con la hermana o prima de un amigo?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha salido de una fiesta con alguien que no conocía?' },
  { tipo: 'quien', texto: '¿Quién de los presentes ha pasado vergüenza en una app de citas?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿cuántas veces ha mentido el Novio sobre sus "noches de trabajo"?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan atrevido fue el Novio en su primera cita con su pareja?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿cuántos nombres de ex recuerda el Novio sin pensar?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan mal se porta el Novio cuando le gusta alguien nuevo?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan sospechosa es la historia de cómo conoció a su pareja?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿cuántas veces ha escrito "mañana te llamo" y no ha llamado?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan difícil fue para el Novio decidir casarse?' },
  { tipo: 'escala', texto: 'Del 0 al 9, ¿qué tan seguido el Novio ha tenido que negar algo frente a su pareja?' },
];

// ==========================================================================
// 4. ESTADO LOCAL
// ==========================================================================
const S = {
  db: null,
  auth: null,
  uid: null,
  listo: false,
  errorFatal: null,
  modo: null,            // 'tablet' | 'jugador' | null
  pin: null,
  pinSugerido: '',
  offset: 0,             // diferencia reloj local ↔ servidor
  conectado: true,
  salaCerrada: false,
  expulsado: false,
  d: vaciarDatos(),
  rondaSuscrita: null,
  subs: new Map(),
  vistaKey: null,
  dynCache: {},
  ui: {
    tipo: 'sino',
    respuesta: null,
    misPreguntas: [],
    testigoAbierto: false,
    privadoVisible: false,
    notificados: new Set(),
    enCurso: new Set(),
    fallos: new Map(),
    wakeLock: null,
  },
};

function vaciarDatos() {
  return {
    meta: null, metaCargada: false, jugadores: {}, jugadoresCargados: false,
    estadoCorte: null, fabrica: null, ronda: null, votos: {}, acciones: {},
    preguntas: {}, privado: null, secreto: null, tragos: {},
  };
}

// ==========================================================================
// 5. UTILIDADES
// ==========================================================================
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const ahora = () => Date.now() + S.offset;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function azarEntero(max) {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % max;
}
function barajar(lista) {
  const l = [...lista];
  for (let i = l.length - 1; i > 0; i--) {
    const j = azarEntero(i + 1);
    [l[i], l[j]] = [l[j], l[i]];
  }
  return l;
}
const alAzar = (lista) => lista[azarEntero(lista.length)];
const nuevoId = () => `${Date.now().toString(36)}${azarEntero(1e6).toString(36)}`;

function mmss(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function limpiarNombre(n) {
  return String(n || '').replace(/\s+/g, ' ').trim().slice(0, 20);
}
function vibrar(patron) {
  try { navigator.vibrate?.(patron); } catch { /* algunos navegadores no lo permiten */ }
}
function sp(ruta = '') {
  return `salas/${S.pin}${ruta ? `/${ruta}` : ''}`;
}
const rf = (ruta) => ref(S.db, sp(ruta));

/** Un jugador está en línea si tiene al menos una conexión viva (ver iniciarPresencia). */
const enLineaObj = (j) => !!j && !!j.conexiones && Object.keys(j.conexiones).length > 0;
const enLinea = (id) => enLineaObj(S.d.jugadores?.[id]);

function jugadoresLista() {
  return Object.entries(S.d.jugadores || {})
    .filter(([, j]) => j && j.nombre)
    .map(([id, j]) => ({ id, ...j, conectado: enLineaObj(j) }))
    .sort((a, b) => (a.unido || 0) - (b.unido || 0));
}
const nombreDe = (id) => S.d.jugadores?.[id]?.nombre || '¿?';
const esNovio = (id) => !!id && S.d.meta?.novioId === id;
function estaActivo(j) {
  if (!j) return false;
  if (enLineaObj(j)) return true;
  return j.ultimaVez && ahora() - j.ultimaVez < GRACIA_RECONEXION_MS;
}

function toast(msg, tipo = 'info') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast visible ${tipo}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.className = 'toast'; }, 3200);
}
function manejarError(err, contexto = '') {
  console.error(contexto, err);
  const code = String(err?.code || err?.message || '');
  if (code.includes('PERMISSION_DENIED') || code.includes('permission_denied')) {
    toast('Acción no permitida en este momento (la fase ya cambió).', 'error');
  } else if (err?.mensajeUsuario) {
    toast(err.mensajeUsuario, 'error');
  } else {
    toast('Algo falló. Revisa tu conexión e intenta de nuevo.', 'error');
  }
}
function errorUsuario(msg) {
  const e = new Error(msg);
  e.mensajeUsuario = msg;
  return e;
}

// ---------- Sonidos suaves (Web Audio, sin archivos externos) ----------
let audioCtx = null;
function ctxAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  } catch { return null; }
}
function sonidoMazo() {
  const c = ctxAudio(); if (!c) return;
  const o = c.createOscillator(); const g = c.createGain();
  o.type = 'triangle'; o.frequency.setValueAtTime(140, c.currentTime);
  o.frequency.exponentialRampToValueAtTime(50, c.currentTime + 0.18);
  g.gain.setValueAtTime(0.35, c.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.25);
  o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.26);
}
function sonidoSirena() {
  const c = ctxAudio(); if (!c) return;
  const o = c.createOscillator(); const g = c.createGain();
  o.type = 'sine';
  const t0 = c.currentTime;
  for (let i = 0; i < 4; i++) {
    o.frequency.setValueAtTime(520, t0 + i * 0.5);
    o.frequency.linearRampToValueAtTime(760, t0 + i * 0.5 + 0.25);
    o.frequency.linearRampToValueAtTime(520, t0 + i * 0.5 + 0.5);
  }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(0.12, t0 + 0.1);
  g.gain.setValueAtTime(0.12, t0 + 1.8);
  g.gain.linearRampToValueAtTime(0.0001, t0 + 2);
  o.connect(g).connect(c.destination); o.start(); o.stop(t0 + 2.05);
}
function confeti(fuerte = true) {
  if (typeof window.confetti !== 'function') return;
  const colores = ['#D97706', '#F59E0B', '#FAFAFA', '#DC2626', '#A8A29E'];
  window.confetti({ particleCount: fuerte ? 160 : 70, spread: 90, origin: { y: 0.6 }, colors: colores });
  if (fuerte) {
    setTimeout(() => window.confetti({ particleCount: 80, angle: 60, spread: 70, origin: { x: 0 }, colors: colores }), 250);
    setTimeout(() => window.confetti({ particleCount: 80, angle: 120, spread: 70, origin: { x: 1 }, colors: colores }), 400);
  }
}

// ---------- Pantalla siempre encendida (Wake Lock) ----------
async function mantenerPantalla() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !S.ui.wakeLock) {
      S.ui.wakeLock = await navigator.wakeLock.request('screen');
      S.ui.wakeLock.addEventListener('release', () => { S.ui.wakeLock = null; });
    }
  } catch { /* no soportado o denegado: no es crítico */ }
}

// ---------- Tema claro / oscuro ----------
function aplicarTema(tema) {
  document.documentElement.dataset.tema = tema;
  localStorage.setItem(LS_TEMA, tema);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = tema === 'claro' ? '#F7F1E6' : '#141214';
}

// ==========================================================================
// 6. MOTOR DE VISTAS
//    Cada vista devuelve { key, html, dyn, alMontar }. Si la key no cambia
//    solo se refrescan las zonas dinámicas (así no se pierden textos que el
//    usuario está escribiendo ni se repiten animaciones).
// ==========================================================================
let renderPendiente = false;
function programarRender() {
  if (renderPendiente) return;
  renderPendiente = true;
  requestAnimationFrame(() => { renderPendiente = false; render(); });
}

function pintar(vista) {
  const app = $('#app');
  if (vista.key !== S.vistaKey) {
    S.vistaKey = vista.key;
    S.dynCache = {};
    app.innerHTML = `<section class="pantalla entrar">${vista.html}</section>`;
    window.scrollTo({ top: 0 });
    vista.alMontar?.();
  }
  for (const [id, html] of Object.entries(vista.dyn || {})) {
    if (S.dynCache[id] === html) continue;
    const el = document.getElementById(id);
    if (el) { el.innerHTML = html; S.dynCache[id] = html; }
  }
  actualizarCuentas();
}

function actualizarCuentas() {
  document.querySelectorAll('[data-fin]').forEach((el) => {
    const resta = Number(el.dataset.fin) - ahora();
    el.textContent = mmss(resta);
    el.classList.toggle('urgente', resta < 10000);
  });
}

function render() {
  if (!S.listo) {
    pintar(S.errorFatal ? vistaError() : { key: 'cargando', html: htmlCargando('Conectando con el tribunal…') });
    pintarAuxiliares();
    return;
  }
  if (S.modo === 'tablet') pintar(vistaTablet());
  else if (S.modo === 'jugador') pintar(vistaJugador());
  else pintar(vistaInicio());
  pintarAuxiliares();
}

function pintarAuxiliares() {
  pintarBarraJuez();
  pintarCorte();
  const banner = $('#banner-conexion');
  let msg = '';
  if (S.listo && S.pin && !S.conectado) msg = '📡 Sin conexión… reconectando automáticamente';
  else if (S.modo === 'jugador' && S.d.meta && !S.d.meta.hostConexiones) msg = '⏳ El Estrado (Tablet) perdió la conexión. Esperando…';
  banner.textContent = msg;
  banner.classList.toggle('visible', !!msg);
}

const htmlCargando = (txt) => `<div class="centro"><div class="spinner"></div><p class="tenue">${esc(txt)}</p></div>`;

function vistaError() {
  return {
    key: 'error',
    html: `<div class="tarjeta centro">
      <div class="icono-xl">⚙️</div>
      <h2>Falta configurar Firebase</h2>
      <p class="tenue">${esc(S.errorFatal)}</p>
      <ol class="pasos">
        <li>Abre <b>app.js</b> y pega tu <code>firebaseConfig</code> al inicio.</li>
        <li>Activa <b>Authentication → Anónimo</b> en la consola de Firebase.</li>
        <li>Publica las reglas de <b>database.rules.json</b>.</li>
      </ol></div>`,
  };
}

// ==========================================================================
// 7. VISTA INICIAL
// ==========================================================================
function vistaInicio() {
  return {
    key: 'inicio',
    html: `
      <div class="tarjeta hero marquesina">
        <div class="emblema"><span class="destello">✨</span><span class="emblema-icono">⚖️💋</span><span class="destello">✨</span></div>
        <p class="ceja">Despedida de soltero • Solo adultos</p>
        <h1 class="titulo-cabaret">El Tribunal<br><span class="acento">del Novio</span></h1>
        <p class="sello-edicion">Edición Cabaret VIP</p>
        <p class="tenue">Secretos, confesiones sin censura, interrogatorios cruzados y tragos hasta el fondo.</p>
        <div class="pila ancho">
          <button class="btn btn-primario btn-xl" data-accion="crearSala">📟 Abrir Estrado<br><small>Modo Tablet / Juez</small></button>
          <button class="btn btn-secundario btn-xl" data-accion="irRegistro">📱 Unirse como Jugador<br><small>Invitado · Celular</small></button>
        </div>
        <button class="btn btn-fantasma" data-accion="alternarTema">🕯️ Cambiar ambiente (Terciopelo Nocturno / Champagne Claro)</button>
      </div>`,
  };
}

// ==========================================================================
// 8. VISTAS DEL JUGADOR (CELULAR)
// ==========================================================================
function vistaJugador() {
  const d = S.d;
  if (S.salaCerrada) return vistaSalaCerrada();
  if (!S.pin || S.expulsado || (d.jugadoresCargados && !d.jugadores[S.uid])) return vistaRegistro();
  if (!d.metaCargada || !d.meta) return { key: 'j-cargando', html: htmlCargando('Entrando a la sala…') };
  const m = d.meta;
  if (m.fase === 'lobby') return jugadorLobby();
  if (m.fase === 'fabrica') return jugadorFabrica();
  if (m.fase === 'control') return jugadorControl();
  if (m.fase === 'ronda') return jugadorRonda();
  return { key: 'j-?', html: htmlCargando('Sincronizando…') };
}

function vistaRegistro() {
  const pin = S.pin || S.pinSugerido || '';
  const sesion = leerSesion();
  return {
    key: `registro-${S.expulsado}`,
    html: `
      <div class="hero compacto">
        <p class="ceja">Acceso a la sala</p>
        <h1 class="titulo-cabaret">📱 Identifícate</h1>
      </div>
      ${S.expulsado ? '<p class="aviso">El Estrado te sacó de la sala. Puedes volver a entrar.</p>' : ''}
      <form class="tarjeta pila" id="form-registro" autocomplete="off">
        <label class="campo"><span>PIN de la sala</span>
          <input id="in-pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="0000" value="${esc(pin)}" required></label>
        <label class="campo"><span>Tu nombre</span>
          <input id="in-nombre" maxlength="20" placeholder="Ej. El Santo" value="${esc(sesion?.nombre || '')}" required></label>
        <button class="btn btn-primario btn-xl" type="submit" data-accion="unirse">🥂 Entrar al Cabaret</button>
      </form>
      <button class="btn btn-fantasma" data-accion="volverInicio">← Volver</button>`,
    alMontar: () => {
      const inP = $('#in-pin'); const inN = $('#in-nombre');
      (inP.value ? inN : inP).focus();
      $('#form-registro').addEventListener('submit', (e) => e.preventDefault());
    },
  };
}

function vistaSalaCerrada() {
  return {
    key: 'cerrada',
    html: `<div class="tarjeta centro">
      <div class="icono-xl">🏁</div>
      <h2>Se levanta la sesión</h2>
      <p class="tenue">La sala terminó o ya no existe.</p>
      <button class="btn btn-primario" data-accion="volverInicio">Volver al inicio</button></div>`,
  };
}

function cabeceraJugador() {
  const yo = S.d.jugadores[S.uid];
  return `<header class="cabecera-jugador">
    <span class="chip">PIN ${esc(S.pin)}</span>
    <span class="chip ${esNovio(S.uid) ? 'chip-oro' : ''}">${esNovio(S.uid) ? '🤵 ' : ''}${esc(yo?.nombre || '')}</span>
  </header>`;
}

function jugadorLobby() {
  const lista = jugadoresLista();
  return {
    key: 'j-lobby',
    html: `${cabeceraJugador()}
      <div class="tarjeta centro">
        <div class="anillo-pulso">🥂</div>
        <h2 class="titulo-cabaret">¡Ya estás en la mesa!</h2>
        <p class="tenue">Espera a que el Estrado abra la Fábrica de Preguntas.</p>
        <div id="d-novio"></div>
      </div>
      <h3 class="subtitulo">En la sala</h3>
      <ul class="lista-jugadores" id="d-lista"></ul>
      <button class="btn btn-fantasma" data-accion="salirSala">Salir de la sala</button>`,
    dyn: {
      'd-novio': esNovio(S.uid) ? '<p class="insignia-novio">👑 ERES EL NOVIO — Exento de roles, blanco principal de la noche</p>' : '',
      'd-lista': htmlListaJugadores(lista),
    },
  };
}

function htmlListaJugadores(lista, opciones = {}) {
  if (!lista.length) return '<li class="tenue">Nadie todavía…</li>';
  return lista.map((j) => `
    <li class="jugador ${estaActivo(j) ? '' : 'offline'}">
      <span class="punto ${j.conectado ? 'on' : ''}"></span>
      <span class="nombre">${esc(j.nombre)}</span>
      ${esNovio(j.id) ? '<span class="insignia">🤵 Novio</span>' : ''}
      ${opciones.extra ? opciones.extra(j) : ''}
      ${opciones.acciones ? `<span class="acciones-jugador">${opciones.acciones(j)}</span>` : ''}
    </li>`).join('');
}

// ---------- Fábrica de preguntas (celular) ----------
function jugadorFabrica() {
  const f = S.d.fabrica || {};
  const abierta = f.abierta && ahora() < f.finTs;
  if (!abierta) {
    return {
      key: 'j-fab-cerrada',
      html: `${cabeceraJugador()}<div class="tarjeta centro">
        <div class="icono-xl">⏰</div><h2>¡Se acabó el tiempo!</h2>
        <p class="tenue">Creaste <b>${S.ui.misPreguntas.length}</b> pregunta(s). Espera al Estrado.</p></div>`,
    };
  }
  const t = S.ui.tipo;
  return {
    key: `j-fab-${f.finTs}`,
    html: `${cabeceraJugador()}
      <div class="tarjeta reloj-tarjeta"><div><span class="ceja">Sin censura</span><h2 class="titulo-cabaret sin-margen">✍️ Fábrica de Preguntas</h2></div>
        <span class="reloj" data-fin="${f.finTs}">7:00</span></div>
      <p class="tenue centro">Tiren a matar. Nadie sabe aún si le tocará ser Juez, Acusador o Defensor.</p>
      <form class="tarjeta pila" id="form-pregunta" autocomplete="off">
        <div class="grid-2">
          <button type="button" class="btn btn-peligro" data-accion="sugerenciaAlAzar">🔥 Una al azar</button>
          <button type="button" class="btn btn-secundario" data-accion="abrirSugerencias">🌶️ Ver el banco</button>
        </div>
        <div class="campo"><span>1. Formato</span><div class="segmentado" id="d-tipos"></div></div>
        <label class="campo"><span>2. Pregunta</span>
          <textarea id="in-texto" maxlength="200" rows="3" placeholder="¿El Novio ha…?"></textarea></label>
        <div class="campo"><span>3. Marca la respuesta correcta</span><div id="d-respuesta"></div></div>
        <button class="btn btn-primario btn-xl" type="submit" data-accion="guardarPregunta">💾 Guardar en el Expediente</button>
      </form>
      <div id="d-mias"></div>`,
    dyn: {
      'd-tipos': Object.entries(TIPOS).map(([k, v]) => `
        <button type="button" class="seg ${t === k ? 'activo' : ''}" data-accion="tipoPregunta" data-tipo="${k}">${v.icono}<br>${esc(v.nombre)}</button>`).join(''),
      'd-respuesta': htmlSelectorRespuesta(t),
      'd-mias': S.ui.misPreguntas.length
        ? `<h3 class="subtitulo">Tus preguntas (${S.ui.misPreguntas.length})</h3><ul class="lista-simple">${S.ui.misPreguntas.slice().reverse().map((p) => `<li>${TIPOS[p.tipo]?.icono || ''} ${esc(p.texto)} <b class="acento">→ ${esc(p.respuesta)}</b></li>`).join('')}</ul>`
        : '<p class="tenue centro">Aún no creas preguntas. ¡Crea todas las que quieras!</p>',
    },
    alMontar: () => $('#form-pregunta').addEventListener('submit', (e) => e.preventDefault()),
  };
}

function opcionesDeTipo(tipo, nombres) {
  if (tipo === 'sino') return ['Sí', 'No'];
  if (tipo === 'escala') return ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  return nombres;
}

function htmlSelectorRespuesta(tipo) {
  const ops = opcionesDeTipo(tipo, jugadoresLista().map((j) => j.nombre));
  const clase = tipo === 'escala' ? 'grid-escala' : tipo === 'sino' ? 'grid-2' : 'grid-nombres';
  if (!ops.length) return '<p class="tenue">No hay jugadores todavía.</p>';
  return `<div class="${clase}">${ops.map((o) => `
    <button type="button" class="opcion ${S.ui.respuesta === o ? 'elegida' : ''}" data-accion="respuesta" data-valor="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
}

// ---------- Entre rondas (celular) ----------
function jugadorControl() {
  const r = S.d.ronda;
  if (r && r.fase === 'sentencia' && r.resultado) return jugadorSentencia(r);
  return {
    key: `j-control-${r?.id || 0}-${r?.fase || ''}`,
    html: `${cabeceraJugador()}<div class="tarjeta centro">
      <div class="icono-xl latido">⚖️</div>
      <h2>${r?.fase === 'anulada' ? 'Ronda anulada por el Juez' : 'La corte se prepara'}</h2>
      <p class="tenue">Esperando a que el Estrado inicie la siguiente ronda…</p></div>
      <div id="d-tragos"></div>`,
    dyn: { 'd-tragos': htmlTablaTragos() },
  };
}

function jugadorSentencia(r) {
  const res = r.resultado;
  const bebo = !!res.bebedores?.[S.uid];
  return {
    key: `j-sent-${r.id}`,
    html: `${cabeceraJugador()}
      <div class="sentencia ${res.tipo} ${bebo ? 'me-toca' : ''}">
        <div class="mazo golpe"><span class="mazo-cabeza">🔨</span><span class="mazo-base"></span></div>
        <h2 class="texto-sentencia">${esc(res.mensaje)}</h2>
        ${bebo ? '<p class="me-toca-texto">🍺 ¡TE TOCA FONDEAR!</p>' : '<p class="tenue">Esta vez te salvaste…</p>'}
        <p class="revela">Respuesta correcta: <b>${esc(res.correcta)}</b></p>
        <p class="tenue">Toman: ${Object.keys(res.bebedores || {}).map(nombreDe).map(esc).join(', ') || '—'}</p>
      </div>
      <p class="tenue centro">Esperando al Estrado…</p>`,
    alMontar: () => {
      if (bebo) vibrar([250, 100, 250, 100, 500]);
      if (res.tipo === 'culpable' || res.tipo === 'ninguna') confeti(false);
    },
  };
}

// ---------- Ronda (celular) ----------
function jugadorRonda() {
  const r = S.d.ronda; const s = S.d.secreto;
  if (!r) return { key: 'j-r-cargando', html: htmlCargando('Cargando ronda…') };
  if (!s || s.rondaId !== r.id) {
    return {
      key: `j-r-espera-${r.id}`,
      html: `${cabeceraJugador()}<div class="tarjeta centro"><div class="icono-xl">⏳</div>
        <h2>Ronda en curso</h2><p class="tenue">Entraste a mitad de ronda. Participarás en la siguiente.</p></div>`,
    };
  }
  switch (r.fase) {
    case 'sorteo': return jugadorSorteo(r, s);
    case 'votacion': return jugadorVotacion(r, s);
    case 'contando': return { key: `j-cont-${r.id}`, html: `${cabeceraJugador()}<div class="tarjeta centro"><div class="icono-xl latido">🧮</div><h2>Contando votos…</h2></div>` };
    case 'deliberacion': return jugadorDeliberacion(r, s);
    case 'interrogatorio': return jugadorInterrogatorio(r, s);
    default: return { key: `j-r-${r.id}-${r.fase}`, html: `${cabeceraJugador()}${htmlCargando('El Juez está dictando sentencia…')}` };
  }
}

function htmlCartaRol(rol, girable = true) {
  const info = ROLES[rol] || ROLES.chismoso;
  const extraJuez = rol === 'juez'
    ? `<div class="mazo golpe infinito"><span class="mazo-cabeza">🔨</span><span class="mazo-base"></span></div><p class="texto-rol-juez">${esc(TEXTOS.juez)}</p>`
    : `<div class="icono-rol">${info.icono}</div><p class="objetivo">${esc(info.objetivo)}</p>`;
  return `<div class="carta-rol ${girable ? '' : 'volteada'} rol-${rol}" ${girable ? 'data-accion="voltearCarta"' : ''}>
    <div class="carta-interior">
      <div class="carta-cara carta-dorso"><span class="ceja">Sobre confidencial</span><div class="sello-lacre">💋</div><p>Toca para revelar tu rol</p><small class="tenue">Que nadie más vea tu pantalla</small></div>
      <div class="carta-cara carta-frente"><span class="etiqueta">Tu papel en esta ronda</span><h2>${esc(info.titulo)}</h2>${extraJuez}</div>
    </div></div>`;
}

function jugadorSorteo(r, s) {
  return {
    key: `j-sorteo-${r.id}`,
    html: `${cabeceraJugador()}
      <p class="centro tenue">Ronda ${r.numero} · Sorteo de roles</p>
      ${htmlCartaRol(s.rol)}
      <p class="centro tenue espera">${s.rol === 'juez' ? '👉 Ve a la Tablet y presiona <b>⚖️ INICIAR EL JUICIO</b>' : 'Esperando a que el Juez inicie el juicio…'}</p>`,
  };
}

function htmlRolesPublicos(r) {
  return `<div class="roles-publicos">
    <span class="chip">⚔️ Acusador: <b>${esc(nombreDe(r.roles?.acusador))}</b></span>
    <span class="chip">🛡️ Defensor: <b>${esc(nombreDe(r.roles?.defensor))}</b></span></div>`;
}

function jugadorVotacion(r, s) {
  const miVoto = S.d.votos?.[S.uid];
  const soyVotante = !!r.votantes?.[S.uid];
  let zona;
  if (s.rol === 'juez') zona = '<div class="tarjeta centro"><div class="icono-xl">🔨</div><p>Estás en el estrado. Dirige la votación desde la Tablet.</p></div>';
  else if (s.esAutor) zona = '<div class="tarjeta centro"><div class="icono-xl">🤐</div><p>Tú escribiste esta pregunta: <b>no votas</b>. Pon cara de póker.</p></div>';
  else if (!soyVotante) zona = '<div class="tarjeta centro"><p class="tenue">No votas en esta ronda (llegaste o te reconectaste tarde).</p></div>';
  else if (miVoto !== undefined) zona = `<div class="tarjeta centro voto-ok"><div class="icono-xl">✅</div><p>Voto registrado: <b>${esc(miVoto)}</b></p><p class="tenue">Esperando a los demás…</p></div>`;
  else {
    const ops = r.pregunta?.opciones || [];
    const clase = r.pregunta?.tipo === 'escala' ? 'grid-escala' : r.pregunta?.tipo === 'sino' ? 'grid-2' : 'grid-nombres';
    zona = `<div class="${clase}">${ops.map((o) => `<button class="opcion grande" data-accion="votar" data-valor="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
  }
  return {
    key: `j-vot-${r.id}`,
    html: `${cabeceraJugador()}${htmlRolesPublicos(r)}
      <div class="tarjeta pregunta-tarjeta"><span class="etiqueta">${TIPOS[r.pregunta?.tipo]?.icono || ''} Pregunta</span>
        <h2>${esc(r.pregunta?.texto)}</h2></div>
      <div id="d-zona"></div>`,
    dyn: { 'd-zona': zona },
  };
}

function htmlSenuelo(r, s) {
  if (s.senuelo !== r.id || S.ui.notificados.has(`senuelo-visto-${r.id}`)) return '';
  return `<div class="senuelo-carta">
    <div class="icono-xl">🤫</div><h2>${esc(TEXTOS.senuelo)}</h2>
    <p class="tenue">Para despistar al Acusador. ¡Que no se note!</p>
    <button class="btn btn-primario" data-accion="cerrarSenuelo" data-rid="${r.id}">Entendido 🤫</button></div>`;
}

function htmlOpcionesAB(r, conBotones) {
  const o = r.opciones || {};
  return `<div class="grid-ab">${['A', 'B'].map((k) => conBotones
    ? `<button class="opcion-ab" data-accion="elegirOpcion" data-opcion="${k}"><span class="letra">${k}</span><span>${esc(o[k])}</span><small>Elegir Opción ${k}</small></button>`
    : `<div class="opcion-ab estatica"><span class="letra">${k}</span><span>${esc(o[k])}</span></div>`).join('')}</div>`;
}

function candidatosTestigo(r) {
  return Object.keys(r.candidatosTestigo || {}).filter((id) => S.d.jugadores[id]);
}

function jugadorDeliberacion(r, s) {
  const yo = S.uid;
  const acc = S.d.acciones?.acusador || {};
  let zona;
  if (yo === r.roles?.acusador) {
    if (acc.eleccion || acc.testigoId) {
      zona = '<div class="tarjeta centro"><div class="icono-xl latido">⚖️</div><p>Decisión enviada al Juez…</p></div>';
    } else if (S.ui.testigoAbierto) {
      zona = `<div class="tarjeta pila"><h3>📣 ¿A qué Chismoso llamas a declarar?</h3>
        <div class="grid-nombres">${candidatosTestigo(r).map((id) => `<button class="opcion" data-accion="llamarTestigo" data-id="${id}">${esc(nombreDe(id))}</button>`).join('')}</div>
        <button class="btn btn-fantasma" data-accion="toggleTestigo">← Cancelar</button></div>`;
    } else {
      zona = `<p class="centro">Eres el <b>Acusador</b>. Las dos respuestas más votadas:</p>
        ${htmlOpcionesAB(r, true)}
        <button class="btn btn-secundario btn-xl" data-accion="toggleTestigo">📣 Llamar a un Testigo</button>`;
    }
  } else if (yo === r.roles?.defensor) {
    zona = `<p class="centro">Eres el <b>Defensor</b>. Las dos respuestas más votadas:</p>${htmlOpcionesAB(r, false)}
      <p class="centro tenue">El Acusador está decidiendo…</p>`;
  } else if (s.rol === 'juez') {
    zona = '<div class="tarjeta centro"><div class="icono-xl">🔨</div><p>Mira la Tablet: ahí está la respuesta correcta.</p></div>';
  } else {
    zona = '<div class="tarjeta centro"><div class="icono-xl latido">🧐</div><p>El Acusador está deliberando…</p></div>';
  }
  return {
    key: `j-delib-${r.id}`,
    html: `${cabeceraJugador()}${htmlRolesPublicos(r)}
      <div class="tarjeta pregunta-tarjeta mini"><h3>${esc(r.pregunta?.texto)}</h3></div>
      <div id="d-senuelo"></div><div id="d-zona"></div>`,
    dyn: { 'd-senuelo': htmlSenuelo(r, s), 'd-zona': zona },
  };
}

function marcasDe(rol) {
  const m = S.d.acciones?.[rol]?.marcas || {};
  return [1, 2, 3].map((n) => !!m[n]);
}

function htmlMarcas(rol, interactivo) {
  return `<div class="marcas">${marcasDe(rol).map((hecha, i) => `
    <button class="marca ${hecha ? 'hecha' : ''}" ${interactivo && !hecha ? `data-accion="marcar" data-rol="${rol}" data-n="${i + 1}"` : 'disabled'}>${hecha ? '✓' : `[${i + 1}]`}</button>`).join('')}</div>`;
}

function jugadorInterrogatorio(r, s) {
  const yo = S.uid;
  const t1 = marcasDe('defensor').every(Boolean);
  const t2 = marcasDe('acusador').every(Boolean);
  const testigo = nombreDe(r.testigoId);
  const acc = S.d.acciones?.acusador || {};
  let zona;
  if (yo === r.roles?.acusador) {
    if (!t1) zona = `<div class="tarjeta pila centro"><h3>Turno 1: haz tus <b>3 preguntas</b> a ${esc(testigo)} en voz alta</h3><p class="tenue">El Defensor las va marcando:</p>${htmlMarcas('defensor', false)}</div>`;
    else if (!t2) zona = `<div class="tarjeta pila centro"><h3>Turno 2: el Defensor pregunta</h3><p class="tenue">Marca cada pregunta que haga:</p>${htmlMarcas('acusador', true)}</div>`;
    else if (acc.eleccion) zona = '<div class="tarjeta centro"><div class="icono-xl latido">⚖️</div><p>Veredicto enviado al Juez…</p></div>';
    else zona = `<p class="centro"><b>Interrogatorio terminado.</b> Dicta tu acusación final:</p>${htmlOpcionesAB(r, true)}`;
  } else if (yo === r.roles?.defensor) {
    if (!t1) zona = `<div class="tarjeta pila centro"><h3>Turno 1: el Acusador pregunta</h3><p class="tenue">Marca cada pregunta que haga:</p>${htmlMarcas('defensor', true)}</div>`;
    else if (!t2) zona = `<div class="tarjeta pila centro"><h3>Turno 2: haz tus <b>3 preguntas</b> a ${esc(testigo)} en voz alta</h3><p class="tenue">El Acusador las va marcando:</p>${htmlMarcas('acusador', false)}</div>`;
    else zona = `${htmlOpcionesAB(r, false)}<p class="centro tenue">El Acusador está eligiendo la respuesta final…</p>`;
  } else if (yo === r.testigoId) {
    zona = `<div class="tarjeta centro testigo"><div class="icono-xl">🎤</div><h2>¡ERES EL TESTIGO!</h2><p>Responde a los abogados… con la verdad, o no.</p>${htmlProgresoInterrogatorio()}</div>`;
  } else {
    zona = `<div class="tarjeta centro"><div class="icono-xl">🎤</div><p>Testigo: <b>${esc(testigo)}</b></p>${htmlProgresoInterrogatorio()}</div>`;
  }
  return {
    key: `j-inter-${r.id}`,
    html: `${cabeceraJugador()}${htmlRolesPublicos(r)}
      <div class="tarjeta pregunta-tarjeta mini"><h3>${esc(r.pregunta?.texto)}</h3></div>
      <div id="d-senuelo"></div><div id="d-zona"></div>`,
    dyn: { 'd-senuelo': htmlSenuelo(r, s), 'd-zona': zona },
  };
}

function htmlProgresoInterrogatorio() {
  const t1 = marcasDe('defensor'); const t2 = marcasDe('acusador');
  const p = (arr) => arr.map((x) => (x ? '●' : '○')).join(' ');
  return `<div class="progreso-inter"><span>⚔️ Acusador pregunta: ${p(t1)}</span><span>🛡️ Defensor pregunta: ${p(t2)}</span></div>`;
}

function htmlTablaTragos() {
  const t = S.d.tragos || {};
  const filas = Object.entries(t).filter(([id]) => S.d.jugadores[id]).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (!filas.length) return '';
  return `<h3 class="subtitulo">🍺 Tabla de la vergüenza</h3><ol class="tabla-tragos">${filas.map(([id, n]) => `<li><span>${esc(nombreDe(id))}</span><b>${n}</b></li>`).join('')}</ol>`;
}

// ==========================================================================
// 9. VISTAS DE LA TABLET (ESTRADO)
// ==========================================================================
function vistaTablet() {
  if (S.salaCerrada) return vistaSalaCerrada();
  const m = S.d.meta;
  if (!S.d.metaCargada || !m) return { key: 't-cargando', html: htmlCargando('Preparando el estrado…') };
  if (m.fase === 'lobby') return tabletLobby();
  if (m.fase === 'fabrica') return tabletFabrica();
  if (m.fase === 'control') return tabletControl();
  if (m.fase === 'ronda') return tabletRonda();
  return { key: 't-?', html: htmlCargando('Sincronizando…') };
}

const urlSala = () => `${location.origin}${location.pathname}?sala=${S.pin}`;

function pintarQR(el, tam) {
  if (!el) return;
  el.innerHTML = '';
  if (typeof window.QRCode !== 'function') { el.innerHTML = `<p class="tenue">${esc(urlSala())}</p>`; return; }
  // eslint-disable-next-line no-new
  new window.QRCode(el, {
    text: urlSala(), width: tam, height: tam, colorDark: '#18181B', colorLight: '#FAFAFA',
    correctLevel: window.QRCode.CorrectLevel.M,
  });
}

function tabletLobby() {
  const lista = jugadoresLista();
  const novio = S.d.meta.novioId;
  const listos = lista.filter(estaActivo).length;
  let acc;
  if (!novio || !S.d.jugadores[novio]) acc = '<p class="aviso">👆 Toca <b>🤵</b> junto al nombre de quien es <b>El Novio</b>.</p>';
  else acc = `${listos < 5 ? `<p class="aviso">Hay ${listos} jugador(es). Se recomiendan 5 o más (Novio + autor + Juez + 2 abogados).</p>` : ''}
    <button class="btn btn-primario btn-xl" data-accion="abrirFabrica">🏭 Abrir Fábrica de Preguntas (7:00)</button>`;
  return {
    key: 't-lobby',
    html: `<div class="tablet-grid">
      <div class="tarjeta centro">
        <span class="etiqueta">Escanea para unirte</span>
        <div class="qr-caja" id="qr"></div>
        <div class="pin-gigante">${esc(S.pin)}</div>
        <p class="tenue url">${esc(urlSala())}</p>
      </div>
      <div class="pila">
        <h2>Jugadores en la sala <span class="chip" id="d-cuenta"></span></h2>
        <ul class="lista-jugadores grande" id="d-lista"></ul>
        <div id="d-acc"></div>
      </div></div>`,
    dyn: {
      'd-cuenta': String(lista.length),
      'd-lista': htmlListaJugadores(lista, {
        acciones: (j) => `<button class="mini-btn ${esNovio(j.id) ? 'activo' : ''}" data-accion="elegirNovio" data-id="${j.id}" title="Marcar como Novio">🤵</button>
          <button class="mini-btn" data-accion="expulsar" data-id="${j.id}" title="Sacar de la sala">✕</button>`,
      }),
      'd-acc': acc,
    },
    alMontar: () => pintarQR($('#qr'), 300),
  };
}

function conteoPorAutor() {
  const c = {};
  Object.values(S.d.preguntas || {}).forEach((p) => { c[p.autorId] = (c[p.autorId] || 0) + 1; });
  return c;
}

function tabletFabrica() {
  const f = S.d.fabrica || {};
  const total = Object.keys(S.d.preguntas || {}).length;
  const disp = Object.values(S.d.preguntas || {}).filter((p) => !p.usada).length;
  const c = conteoPorAutor();
  return {
    key: `t-fab-${f.finTs}`,
    html: `<div class="centro pila">
      <span class="etiqueta">🏭 Fábrica de Preguntas</span>
      <div class="reloj gigante" data-fin="${f.finTs}">7:00</div>
      <div class="kpis" id="d-kpis"></div>
      <ul class="lista-jugadores grande columnas" id="d-lista"></ul>
      <button class="btn btn-peligro btn-xl" data-accion="finalizarFabrica">⏹️ Finalizar tiempo ahora</button></div>`,
    dyn: {
      'd-kpis': `<div class="kpi"><b>${total}</b><span>expedientes listos para el juicio</span></div><div class="kpi"><b>${disp}</b><span>sin usar</span></div>`,
      'd-lista': htmlListaJugadores(jugadoresLista(), { extra: (j) => `<span class="chip">${c[j.id] || 0} ✍️</span>` }),
    },
  };
}

function tabletControl() {
  const r = S.d.ronda;
  const disp = Object.values(S.d.preguntas || {}).filter((p) => !p.usada).length;
  let cabeza = '<div class="centro"><div class="icono-xl">⚖️</div><h2>La corte está lista</h2><p class="tenue">Cuando quieras, inicia la primera ronda.</p></div>';
  const sentencia = r && r.fase === 'sentencia' && r.resultado;
  if (sentencia) {
    const res = r.resultado;
    cabeza = `<div class="sentencia ${res.tipo}">
      <div class="mazo golpe"><span class="mazo-cabeza">🔨</span><span class="mazo-base"></span></div>
      <h1 class="texto-sentencia">${esc(res.mensaje)}</h1>
      <p class="revela">Respuesta correcta: <b>${esc(res.correcta)}</b> · El Acusador eligió: <b>${esc(res.elegido ?? '⚡ Ninguna')}</b></p>
      <p class="bebedores">🍺 ${Object.keys(res.bebedores || {}).map(nombreDe).map(esc).join(' · ') || '—'}</p></div>`;
  } else if (r?.fase === 'anulada') {
    cabeza = '<div class="centro"><div class="icono-xl">↩️</div><h2>Ronda anulada</h2><p class="tenue">La pregunta regresó al banco.</p></div>';
  }
  return {
    key: `t-ctrl-${r?.id || 0}-${r?.fase || ''}`,
    html: `${cabeza}
      <div class="botonera-control">
        <button class="btn btn-primario btn-xl" data-accion="iniciarRonda">🔄 ${r ? 'Iniciar Otra Ronda' : 'Iniciar Primera Ronda'}<br><small id="d-disp"></small></button>
        <button class="btn btn-secundario btn-xl" data-accion="abrirFabrica">➕ Ajustar / Agregar Preguntas</button>
        <button class="btn btn-peligro btn-xl" data-accion="terminarJuego">🛑 Terminar el Juego<br><small>Vaciar base de datos</small></button>
      </div>
      <div id="d-tragos"></div>`,
    dyn: {
      'd-disp': `${disp} pregunta(s) disponibles`,
      'd-tragos': htmlTablaTragos(),
    },
    alMontar: () => {
      if (sentencia && !S.ui.notificados.has(`celebrado-${r.id}`)) {
        S.ui.notificados.add(`celebrado-${r.id}`);
        sonidoMazo(); setTimeout(sonidoMazo, 260);
        confeti(true);
      }
    },
  };
}

function htmlCajaPrivada() {
  const p = S.d.privado || {};
  return `<div class="caja-privada ${S.ui.privadoVisible ? 'revelada' : ''}" data-accion="togglePrivado">
    <span class="etiqueta">🔒 Solo para el Juez · toca para ${S.ui.privadoVisible ? 'ocultar' : 'ver'}</span>
    <div class="contenido-privado">
      <p>Respuesta correcta: <b>${esc(p.correcta)}</b></p>
      <p>Autor de la pregunta: <b>${esc(p.autorNombre)}</b></p>
    </div></div>`;
}

function htmlMenuEmergencia() {
  return '<button class="btn btn-fantasma pequeno" data-accion="anularRonda">↩️ Anular ronda (si alguien se fue)</button>';
}

function faltanPorVotar() {
  const r = S.d.ronda; if (!r) return [];
  return Object.keys(r.votantes || {}).filter((id) => S.d.votos?.[id] === undefined && S.d.jugadores[id]);
}

function tabletRonda() {
  const r = S.d.ronda;
  if (!r) return { key: 't-r-cargando', html: htmlCargando('Cargando ronda…') };
  const cab = `<div class="cabecera-ronda"><span class="chip chip-oro">Ronda ${r.numero}</span>${r.fase !== 'sorteo' ? htmlRolesPublicos(r) : ''}</div>`;
  const preg = `<div class="tarjeta pregunta-tarjeta"><span class="etiqueta">${TIPOS[r.pregunta?.tipo]?.icono || ''} ${esc(TIPOS[r.pregunta?.tipo]?.nombre)}</span><h1>${esc(r.pregunta?.texto)}</h1></div>`;

  if (r.fase === 'sorteo') {
    return {
      key: `t-sorteo-${r.id}`,
      html: `${cab}<div class="centro pila">
        <div class="icono-xl giro">🎲</div>
        <h1>Roles sorteados en secreto</h1>
        <p class="grande">Revisen sus celulares. <b>El nuevo Juez</b>: toma la Tablet y siéntate en el estrado.</p>
        <button class="btn btn-primario btn-gigante" data-accion="iniciarJuicio">⚖️ INICIAR EL JUICIO</button>
        <div class="fila"><button class="btn btn-fantasma pequeno" data-accion="resortear">🔁 Volver a sortear roles</button>${htmlMenuEmergencia()}</div>
      </div>`,
    };
  }
  if (r.fase === 'votacion') {
    const fin = (r.inicioVotacion || ahora()) + LIMITE_VOTO_MS;
    const faltan = faltanPorVotar();
    const vencido = ahora() >= fin;
    const todosOffline = faltan.length > 0 && faltan.every((id) => !enLinea(id));
    let sanciones = '<p class="tenue">Esperando votos…</p>';
    if (faltan.length && (vencido || todosOffline)) {
      sanciones = `<div class="fila">
        <button class="btn btn-peligro" data-accion="tragoLentos">🍺 Mandar Trago por Lento</button>
        <button class="btn btn-secundario" data-accion="forzarCierre">⏭️ Forzar Cierre de Votación</button></div>`;
    }
    return {
      key: `t-vot-${r.id}`,
      html: `${cab}${preg}
        <div class="opciones-tablet">${(r.pregunta?.opciones || []).map((o) => `<span class="chip">${esc(o)}</span>`).join('')}</div>
        <div class="monitor tarjeta">
          <div class="monitor-cab"><h3>⏱️ Monitor de lentos</h3><span class="reloj" data-fin="${fin}">0:30</span></div>
          <div id="d-faltan"></div><div id="d-sanciones"></div>
        </div>${htmlMenuEmergencia()}`,
      dyn: {
        'd-faltan': faltan.length
          ? `<p>Faltan por responder (${faltan.length}/${Object.keys(r.votantes || {}).length}):</p><div class="fila envolver">${faltan.map((id) => `<span class="chip chip-peligro ${enLinea(id) ? '' : 'offline'}">${esc(nombreDe(id))}${enLinea(id) ? '' : ' 📴'}</span>`).join('')}</div>`
          : '<p class="acento">✅ ¡Todos votaron!</p>',
        'd-sanciones': sanciones,
      },
    };
  }
  if (r.fase === 'contando') return { key: `t-cont-${r.id}`, html: `${cab}${htmlCargando('Contando votos…')}` };

  if (r.fase === 'deliberacion' || r.fase === 'interrogatorio') {
    const enInter = r.fase === 'interrogatorio';
    const p = S.d.privado || {};
    const esAutor = enInter && r.testigoId && r.testigoId === p.autorId;
    let estado;
    if (!enInter) estado = '<p class="grande latido-suave">🧐 El Acusador está decidiendo: Opción A, Opción B o llamar a un Testigo…</p>';
    else {
      const t1 = marcasDe('defensor').every(Boolean); const t2 = marcasDe('acusador').every(Boolean);
      estado = `<div class="tarjeta"><h2>🎤 Testigo: ${esc(nombreDe(r.testigoId))}</h2>
        <p>${!t1 ? 'Turno 1: el Acusador hace 3 preguntas' : !t2 ? 'Turno 2: el Defensor hace 3 preguntas' : 'Interrogatorio terminado: el Acusador elige la respuesta final'}</p>
        ${htmlProgresoInterrogatorio()}</div>`;
    }
    return {
      key: `t-${r.fase}-${r.id}`,
      html: `${cab}<div class="tarjeta pregunta-tarjeta mini"><h2>${esc(r.pregunta?.texto)}</h2></div>
        ${htmlOpcionesAB(r, false)}
        <div id="d-privado"></div><div id="d-estado"></div><div id="d-rayo"></div>${htmlMenuEmergencia()}`,
      dyn: {
        'd-privado': htmlCajaPrivada(),
        'd-estado': estado,
        'd-rayo': esAutor ? '<button class="btn btn-rayo btn-gigante" data-accion="ningunaCorrecta">⚡ ¡Ninguna es correcta! (Todos fondean menos el Testigo)</button>' : '',
      },
    };
  }
  return { key: `t-r-${r.id}-${r.fase}`, html: `${cab}${htmlCargando('Dictando sentencia…')}` };
}

// ---------- Barra fija de poderes del Juez ----------
function pintarBarraJuez() {
  const barra = $('#barra-juez');
  const activa = S.modo === 'tablet' && S.pin && S.d.meta && !S.salaCerrada;
  document.body.classList.toggle('con-barra', !!activa);
  if (!activa) {
    if (S.ui.barraHtml) { barra.innerHTML = ''; S.ui.barraHtml = ''; }
    document.body.style.setProperty('--barra-alto', '0px');
    return;
  }
  const e = S.d.estadoCorte || {};
  const html = `
    <div class="barra-marca"><span>👑</span><span class="titulo-cabaret marca-vip">ESTRADOS VIP</span><b class="chip chip-oro">SALA ${esc(S.pin)}</b><button class="mini-btn" data-accion="mostrarQR" title="Mostrar QR">📱</button><button class="mini-btn" data-accion="alternarTema" title="Tema">🌗</button></div>
    <div class="barra-poderes">
      ${e.tipo === 'desacato'
        ? '<button class="poder activo" data-accion="levantarCorte">✅ Levantar Desacato</button>'
        : '<button class="poder" data-accion="desacato">🔨 Acusar de Desacato</button>'}
      <button class="poder" data-accion="silencio" ${e.tipo === 'silencio' ? 'disabled' : ''}>🤫 ¡Silencio en la Corte!</button>
      ${e.tipo === 'receso'
        ? '<button class="poder activo" data-accion="levantarCorte">✅ Levantar Receso</button>'
        : '<button class="poder" data-accion="receso">🍻 Mandar a Receso</button>'}
    </div>
    ${e.tipo && e.tipo !== 'ninguno' ? `<div class="barra-estado">${esc(textoEstadoCorte(e))}</div>` : ''}`;
  // Se compara contra la última cadena pintada (no contra innerHTML, que el navegador normaliza)
  // para no recrear los botones cada 500 ms y que ningún toque se pierda.
  if (S.ui.barraHtml !== html) { barra.innerHTML = html; S.ui.barraHtml = html; }
  // El contenido se desplaza según la altura real de la barra (puede ocupar 1 o 2 líneas).
  document.body.style.setProperty('--barra-alto', `${barra.offsetHeight}px`);
}

function textoEstadoCorte(e) {
  switch (e.tipo) {
    case 'desacato': return TEXTOS.desacato(e.nombre || '');
    case 'silencio': return TEXTOS.silencio;
    case 'receso': return TEXTOS.receso;
    case 'lentos': return `🍺 TRAGO POR LENTOS: ${(e.nombres || []).join(', ')}`;
    default: return '';
  }
}

function estadoCorteVigente() {
  const e = S.d.estadoCorte;
  if (!e || !e.tipo || e.tipo === 'ninguno') return null;
  if (e.hasta && ahora() >= e.hasta) return null;
  return e;
}

// ---------- Capa de bloqueo (celulares) / sirena (tablet) ----------
function pintarCorte() {
  const capa = $('#corte');
  const e = S.pin ? estadoCorteVigente() : null;
  document.body.classList.toggle('sirena', !!e && (e.tipo === 'receso' || e.tipo === 'desacato'));
  if (!e || S.modo !== 'jugador' || S.salaCerrada) {
    if (capa.classList.contains('visible')) { capa.classList.remove('visible'); capa.innerHTML = ''; S.dynCache.corte = null; }
    return;
  }
  const soyYo = e.tipo === 'desacato' ? e.jugadorId === S.uid : e.tipo === 'lentos' ? !!e.ids?.[S.uid] : false;
  const icono = { desacato: '⚠️', silencio: '🤫', receso: '🚨', lentos: '🍺' }[e.tipo] || '⚖️';
  const html = `<div class="telon"></div><div class="corte-caja tipo-${e.tipo} ${soyYo ? 'soy-yo' : ''}">
    <div class="sello-orden">ORDEN DE LA CORTE</div>
    ${e.tipo === 'desacato' ? '<div class="mazo golpe infinito"><span class="mazo-cabeza">🔨</span><span class="mazo-base"></span></div>' : `<div class="icono-xl latido">${icono}</div>`}
    <h1>${esc(textoEstadoCorte(e))}</h1>
    ${soyYo ? '<p class="grande">👉 ¡ERES TÚ! 🍺</p>' : ''}
    ${e.hasta ? `<p class="reloj" data-fin="${e.hasta}"></p>` : '<p class="tenue">Solo el Juez puede levantar esta orden.</p>'}
  </div>`;
  if (S.dynCache.corte !== html) { capa.innerHTML = html; S.dynCache.corte = html; }
  capa.classList.add('visible');
}

// ==========================================================================
// 10. MODALES
// ==========================================================================
let resolverModal = null;
function abrirModal({ titulo, html = '', botones = [] }) {
  if (resolverModal) { const anterior = resolverModal; resolverModal = null; anterior(''); }
  const modal = $('#modal');
  modal.innerHTML = `<div class="modal-caja" role="dialog" aria-modal="true">
    <h2>${esc(titulo)}</h2><div class="modal-cuerpo">${html}</div>
    <div class="modal-botones">${botones.map((b) => `<button class="btn ${b.clase || 'btn-secundario'}" data-modal-valor="${esc(b.valor)}">${esc(b.texto)}</button>`).join('')}</div></div>`;
  modal.classList.add('visible');
  return new Promise((res) => { resolverModal = res; });
}
function cerrarModal(valor) {
  $('#modal').classList.remove('visible');
  $('#modal').innerHTML = '';
  const r = resolverModal; resolverModal = null;
  r?.(valor);
}
async function confirmar(titulo, texto, textoOk = 'Sí', claseOk = 'btn-primario') {
  const v = await abrirModal({
    titulo, html: `<p>${esc(texto)}</p>`,
    botones: [{ texto: 'Cancelar', valor: 'no', clase: 'btn-fantasma' }, { texto: textoOk, valor: 'si', clase: claseOk }],
  });
  return v === 'si';
}

// ==========================================================================
// 11. SESIÓN LOCAL Y SUSCRIPCIONES A FIREBASE
// ==========================================================================
function leerSesion() {
  try { return JSON.parse(localStorage.getItem(LS_SESION) || 'null'); } catch { return null; }
}
function guardarSesion(datos) {
  localStorage.setItem(LS_SESION, JSON.stringify({ ...leerSesion(), ...datos }));
}
function cargarMisPreguntas() {
  try { S.ui.misPreguntas = JSON.parse(localStorage.getItem(LS_MIS_PREGUNTAS + S.pin) || '[]'); } catch { S.ui.misPreguntas = []; }
}

function escuchar(clave, ruta, alDato, alError) {
  dejar(clave);
  const unsub = onValue(ref(S.db, ruta), (snap) => {
    alDato(snap.val());
    hostProcesar();
    programarRender();
  }, (err) => {
    console.warn(`[listener ${clave}]`, err?.code || err);
    alError?.(err);
    programarRender();
  });
  S.subs.set(clave, unsub);
}
function dejar(clave) {
  const u = S.subs.get(clave);
  if (u) { try { u(); } catch { /* noop */ } S.subs.delete(clave); }
}
function dejarTodo() { [...S.subs.keys()].forEach(dejar); }

function suscribirSala() {
  dejarTodo();
  S.d = vaciarDatos();
  S.rondaSuscrita = null;
  S.salaCerrada = false;
  const host = S.modo === 'tablet';
  escuchar('meta', sp('meta'), (v) => {
    S.d.meta = v; S.d.metaCargada = true;
    if (!v) salaTerminada();
  }, () => salaTerminada());
  escuchar('jugadores', sp('jugadores'), (v) => {
    S.d.jugadores = v || {}; S.d.jugadoresCargados = true;
    if (!host && !S.d.jugadores[S.uid] && !S.expulsado && !S.salaCerrada) {
      S.expulsado = true;
      cancelarPresencia();
    }
  });
  escuchar('estadoCorte', sp('estadoCorte'), (v) => { S.d.estadoCorte = v; alCambiarEstadoCorte(); });
  escuchar('fabrica', sp('fabrica'), (v) => { S.d.fabrica = v; });
  escuchar('tragos', sp('tragos'), (v) => { S.d.tragos = v || {}; });
  escuchar('ronda', sp('ronda'), (v) => {
    S.d.ronda = v;
    resuscribirRonda();
    alCambiarRondaJugador();
  });
  if (host) {
    escuchar('preguntas', sp('preguntas'), (v) => { S.d.preguntas = v || {}; });
    escuchar('privado', sp('privado'), (v) => { S.d.privado = v; });
  } else {
    escuchar('secreto', sp(`secretos/${S.uid}`), (v) => { S.d.secreto = v; alCambiarRondaJugador(); });
  }
  iniciarPresencia();
}

function resuscribirRonda() {
  const rid = S.d.ronda?.id || null;
  if (rid === S.rondaSuscrita) return;
  S.rondaSuscrita = rid;
  S.d.votos = {}; S.d.acciones = {};
  S.ui.testigoAbierto = false; S.ui.privadoVisible = false;
  dejar('votos'); dejar('acciones');
  if (!rid) return;
  escuchar('votos', sp(`votos/${rid}`), (v) => { S.d.votos = v || {}; });
  escuchar('acciones', sp(`acciones/${rid}`), (v) => { S.d.acciones = v || {}; });
}

// ---------- Presencia (conectado / desconectado) ----------
// Cada conexión crea su propia llave en .../conexiones/{id} con onDisconnect().remove().
// Así, si una conexión vieja "muere" tarde (corte de red breve), solo borra SU llave
// y nunca marca como desconectado a un dispositivo que ya se reconectó.
function iniciarPresencia() {
  dejar('presencia');
  const unsub = onValue(ref(S.db, '.info/connected'), async (snap) => {
    S.conectado = snap.val() === true;
    programarRender();
    if (!S.conectado || !S.pin || S.salaCerrada) return;
    try {
      const base = S.modo === 'tablet' ? 'meta/hostConexiones' : `jugadores/${S.uid}/conexiones`;
      if (S.modo === 'jugador' && S.expulsado) return;
      const con = push(rf(base));
      S.ui.conexionRef = con;
      await onDisconnect(con).remove();
      if (S.modo === 'jugador') await onDisconnect(rf(`jugadores/${S.uid}/ultimaVez`)).set(serverTimestamp());
      await set(con, true);
    } catch (err) {
      console.warn('[presencia]', err?.code || err);
    }
  });
  S.subs.set('presencia', unsub);
}
function cancelarPresencia() {
  if (!S.pin || !S.db) return;
  const con = S.ui.conexionRef;
  if (con) { onDisconnect(con).cancel().catch(() => {}); remove(con).catch(() => {}); }
  if (S.modo === 'jugador') onDisconnect(rf(`jugadores/${S.uid}/ultimaVez`)).cancel().catch(() => {});
  S.ui.conexionRef = null;
}

function salaTerminada() {
  if (S.salaCerrada) return;
  S.salaCerrada = true;
  cancelarPresencia();
  dejarTodo();
  localStorage.removeItem(LS_SESION);
  programarRender();
}

// ---------- Reacciones locales (vibración / sonidos) ----------
function alCambiarEstadoCorte() {
  const e = S.d.estadoCorte;
  if (!e || !e.id || e.tipo === 'ninguno' || S.ui.notificados.has(`corte-${e.id}`)) return;
  S.ui.notificados.add(`corte-${e.id}`);
  if (e.hasta && ahora() >= e.hasta) return;
  if (S.modo === 'tablet') {
    if (e.tipo === 'receso' || e.tipo === 'desacato') sonidoSirena(); else sonidoMazo();
    return;
  }
  const soyYo = (e.tipo === 'desacato' && e.jugadorId === S.uid) || (e.tipo === 'lentos' && e.ids?.[S.uid]);
  vibrar(soyYo ? [400, 120, 400, 120, 600] : e.tipo === 'receso' ? [300, 150, 300, 150, 300] : [200]);
}

function alCambiarRondaJugador() {
  if (S.modo !== 'jugador') return;
  const r = S.d.ronda; const s = S.d.secreto;
  if (!r || !s || s.rondaId !== r.id) return;
  if (s.senuelo === r.id && !S.ui.notificados.has(`senuelo-${r.id}`)) {
    S.ui.notificados.add(`senuelo-${r.id}`);
    vibrar([120, 60, 120, 60, 120, 60, 300]);
  }
}

// ==========================================================================
// 12. ACCIONES DE LA TABLET (AUTORIDAD DEL JUEGO)
// ==========================================================================
async function crearSala() {
  ctxAudio();
  for (let intento = 0; intento < 25; intento++) {
    const pin = String(1000 + azarEntero(9000));
    const datos = {
      meta: {
        hostUid: S.uid, activa: true, fase: 'lobby', creada: serverTimestamp(),
        expira: ahora() + EXPIRA_SALA_MS, rondaNum: 0,
      },
      fabrica: { abierta: false, finTs: 0 },
      estadoCorte: { tipo: 'ninguno', id: nuevoId() },
    };
    try {
      // La regla solo permite crear si el PIN está libre (o caducado).
      await set(ref(S.db, `salas/${pin}`), datos);
      S.pin = pin; S.modo = 'tablet';
      guardarSesion({ modo: 'tablet', pin });
      suscribirSala();
      mantenerPantalla();
      return;
    } catch (err) {
      if (!String(err?.code || err?.message).toUpperCase().includes('PERMISSION')) throw err;
    }
  }
  throw errorUsuario('No se encontró un PIN libre. Intenta de nuevo.');
}

async function txRonda(fn) {
  const res = await runTransaction(rf('ronda'), (actual) => {
    if (!actual) return actual;
    return fn(actual);
  }, { applyLocally: true });
  return res.committed && !!res.snapshot.val();
}

async function abrirFabrica() {
  const m = S.d.meta;
  if (m.fase === 'lobby' && !m.novioId) throw errorUsuario('Primero elige quién es El Novio.');
  if (m.fase !== 'lobby' && m.fase !== 'control') return;
  await update(rf(), {
    fabrica: { abierta: true, finTs: ahora() + DURACION_FABRICA_MS, inicio: serverTimestamp() },
    'meta/fase': 'fabrica',
    'meta/expira': ahora() + EXPIRA_SALA_MS,
  });
}

async function cerrarFabrica() {
  if (S.d.meta?.fase !== 'fabrica') return;
  await update(rf(), { 'fabrica/abierta': false, 'meta/fase': 'control' });
}

/** Sortea pregunta + roles. Si `mismaPregunta` viene, re-sortea roles con esa pregunta. */
async function iniciarRonda(mismaPregunta = null) {
  const m = S.d.meta;
  const jugadores = jugadoresLista();
  const novio = m.novioId;
  let candidatas = Object.entries(S.d.preguntas || {}).filter(([, p]) => !p.usada);
  if (mismaPregunta) candidatas = candidatas.filter(([id]) => id === mismaPregunta);
  if (!candidatas.length) throw errorUsuario('No quedan preguntas sin usar. Usa "➕ Ajustar / Agregar Preguntas".');

  const juezAnterior = S.d.privado?.juezId;
  for (const [qid, p] of barajar(candidatas)) {
    // Se excluye SIEMPRE al Novio y al autor de la pregunta en turno.
    let pool = barajar(jugadores.filter((j) => j.conectado && j.id !== novio && j.id !== p.autorId));
    if (pool.length < 3) continue;
    if (pool[0].id === juezAnterior && pool.length > 3) [pool[0], pool[3]] = [pool[3], pool[0]];
    const [juez, acusador, defensor] = pool;

    const nuevaPregunta = !mismaPregunta;
    const numero = (m.rondaNum || 0) + (nuevaPregunta ? 1 : 0);
    const rid = `r${numero}-${nuevoId()}`;
    const nombres = jugadores.map((j) => j.nombre);
    let opciones = opcionesDeTipo(p.tipo, nombres);
    if (!opciones.includes(p.respuestaCorrecta)) opciones = [...opciones, p.respuestaCorrecta];

    const votantes = {};
    jugadores.filter((j) => estaActivo(j) && j.id !== juez.id && j.id !== p.autorId).forEach((j) => { votantes[j.id] = true; });
    const candidatosTestigo = {};
    jugadores.filter((j) => ![juez.id, acusador.id, defensor.id, novio].includes(j.id)).forEach((j) => { candidatosTestigo[j.id] = true; });

    const secretos = {};
    jugadores.forEach((j) => {
      let rol = 'chismoso';
      if (j.id === novio) rol = 'novio';
      else if (j.id === juez.id) rol = 'juez';
      else if (j.id === acusador.id) rol = 'acusador';
      else if (j.id === defensor.id) rol = 'defensor';
      secretos[j.id] = { rondaId: rid, rol, esAutor: j.id === p.autorId, senuelo: false };
    });

    await update(rf(), {
      ronda: {
        id: rid, numero, fase: 'sorteo', preguntaId: qid,
        pregunta: { texto: p.texto, tipo: p.tipo, opciones },
        roles: { acusador: acusador.id, defensor: defensor.id },
        votantes, candidatosTestigo, creada: serverTimestamp(),
      },
      privado: {
        rondaId: rid, juezId: juez.id, correcta: p.respuestaCorrecta,
        autorId: p.autorId, autorNombre: p.autorNombre, preguntaId: qid,
      },
      secretos,
      votos: null,
      acciones: null,
      'meta/fase': 'ronda',
      'meta/rondaNum': numero,
      'meta/expira': ahora() + EXPIRA_SALA_MS,
    });
    return;
  }
  throw errorUsuario('No hay suficientes jugadores conectados: se necesitan 3 además del Novio y del autor de la pregunta.');
}

async function iniciarJuicio() {
  ctxAudio();
  await txRonda((r) => {
    if (r.fase !== 'sorteo') return undefined;
    r.fase = 'votacion';
    r.inicioVotacion = ahora();
    return r;
  });
  sonidoMazo();
}

async function cerrarVotacion() {
  // Paso 1 (atómico): votacion → contando. Desde aquí las reglas rechazan votos nuevos.
  await txRonda((r) => {
    if (r.fase !== 'votacion') return undefined;
    r.fase = 'contando';
    r.cierreVotacion = ahora();
    return r;
  });
  // Paso 2 lo ejecuta hostProcesar() → finalizarConteo() (una sola vez).
}

/** Calcula Opción A/B (top 2) con la regla de integridad y elige el Señuelo. */
async function finalizarConteo() {
  const r = S.d.ronda; const p = S.d.privado;
  if (!r || r.fase !== 'contando') return;
  if (!p || p.rondaId !== r.id) throw new Error('Datos privados aún no sincronizados');
  const votos = (await get(rf(`votos/${r.id}`))).val() || {};
  const conteo = {};
  Object.values(votos).forEach((v) => { conteo[v] = (conteo[v] || 0) + 1; });
  // Empates: se rompen al azar (barajar y luego ordenar de forma estable).
  const orden = barajar(Object.keys(conteo)).sort((a, b) => conteo[b] - conteo[a]);
  const correcta = p.correcta;
  let A = orden[0]; let B = orden[1];
  if (A !== correcta && B !== correcta) B = correcta;           // Regla de integridad
  const ops = r.pregunta?.opciones || [];
  if (A === undefined) A = alAzar(ops.filter((o) => o !== B)) ?? '—';
  if (B === undefined) B = alAzar(ops.filter((o) => o !== A)) ?? '—';

  const quienesVotaron = Object.keys(votos).filter((id) => S.d.jugadores[id]);
  const poolSenuelo = quienesVotaron.length ? quienesVotaron : Object.keys(r.votantes || {}).filter((id) => S.d.jugadores[id]);
  const senuelo = poolSenuelo.length ? alAzar(poolSenuelo) : null;

  const cambios = {
    'ronda/fase': 'deliberacion',
    'ronda/opciones': { A, B },
    'ronda/totalVotos': Object.keys(votos).length,
    'privado/conteo': conteo,
    'privado/senueloId': senuelo,
  };
  if (senuelo) cambios[`secretos/${senuelo}/senuelo`] = r.id;
  await update(rf(), cambios);
}

function calcularResultado(modo) {
  const r = S.d.ronda; const p = S.d.privado; const m = S.d.meta;
  const testigoId = r.testigoId || null;
  const bebedores = {};
  let tipo; let mensaje; let elegido = null;
  if (modo === 'ninguna') {
    tipo = 'ninguna'; mensaje = TEXTOS.ninguna;
    jugadoresLista().forEach((j) => { if (j.id !== testigoId) bebedores[j.id] = true; });
  } else {
    elegido = r.opciones?.[modo] ?? null;
    if (elegido === p.correcta) {
      tipo = 'culpable'; mensaje = TEXTOS.culpable;
      if (m.novioId) bebedores[m.novioId] = true;
      bebedores[r.roles.defensor] = true;
    } else {
      tipo = 'inocente'; mensaje = testigoId ? TEXTOS.inocenteTestigo : TEXTOS.inocente;
      bebedores[r.roles.acusador] = true;
      if (testigoId) bebedores[testigoId] = true;
    }
  }
  return { tipo, mensaje, eleccion: modo, elegido, correcta: p.correcta, testigoId, bebedores, ts: ahora() };
}

async function dictarVeredicto(modo) {
  const r = S.d.ronda; const p = S.d.privado;
  if (!r || !p || p.rondaId !== r.id) throw new Error('Datos privados aún no sincronizados');
  const resultado = calcularResultado(modo);
  await txRonda((x) => {
    if (x.id !== r.id || (x.fase !== 'deliberacion' && x.fase !== 'interrogatorio')) return undefined;
    if (modo === 'ninguna' && x.fase !== 'interrogatorio') return undefined;
    x.fase = 'sentencia';
    x.resultado = resultado;
    return x;
  });
  // El cierre (usada:true, tragos, fase control) lo aplica reconciliarSentencia().
}

/** Idempotente: marca la pregunta como usada, suma tragos y vuelve a "control". */
async function reconciliarSentencia() {
  const r = S.d.ronda;
  if (!r || r.fase !== 'sentencia' || !r.resultado || S.d.meta?.fase !== 'ronda') return;
  const cambios = { 'meta/fase': 'control' };
  if (!r.tragosAplicados) {
    cambios['ronda/tragosAplicados'] = true;
    Object.keys(r.resultado.bebedores || {}).forEach((id) => { cambios[`tragos/${id}`] = (S.d.tragos?.[id] || 0) + 1; });
  }
  if (r.preguntaId) cambios[`preguntas/${r.preguntaId}/usada`] = true;
  await update(rf(), cambios);
}

/** Bucle de autoridad de la tablet: se ejecuta en cada cambio de datos y cada 500 ms. */
function hostProcesar() {
  if (S.modo !== 'tablet' || !S.d.meta || S.salaCerrada) return;
  const m = S.d.meta; const r = S.d.ronda; const e = S.d.estadoCorte; const f = S.d.fabrica;

  if (m.fase === 'fabrica' && f?.abierta && ahora() >= f.finTs) unaVez('cerrarFabrica', cerrarFabrica);
  if (e?.hasta && ahora() >= e.hasta && (e.tipo === 'silencio' || e.tipo === 'lentos')) {
    unaVez(`limpiarCorte-${e.id}`, () => limpiarCorte(e.id));
  }
  if (!r || m.fase !== 'ronda') return;
  if (r.fase === 'votacion' && S.rondaSuscrita === r.id && faltanPorVotar().length === 0) unaVez(`cerrarVot-${r.id}`, cerrarVotacion);
  if (r.fase === 'contando') unaVez(`conteo-${r.id}`, finalizarConteo);
  if (r.fase === 'deliberacion' || r.fase === 'interrogatorio') procesarAcciones(r);
  if (r.fase === 'sentencia') unaVez(`sentencia-${r.id}`, reconciliarSentencia);
}

function procesarAcciones(r) {
  if (S.rondaSuscrita !== r.id) return;
  const a = S.d.acciones?.acusador || {};
  if (r.fase === 'deliberacion' && a.testigoId) {
    unaVez(`testigo-${r.id}`, () => txRonda((x) => {
      if (x.id !== r.id || x.fase !== 'deliberacion') return undefined;
      x.fase = 'interrogatorio';
      x.testigoId = a.testigoId;
      return x;
    }));
    return;
  }
  if (a.eleccion === 'A' || a.eleccion === 'B') unaVez(`veredicto-${r.id}`, () => dictarVeredicto(a.eleccion));
}

/** Ejecuta una operación asíncrona una sola vez a la vez, con pausa de 3 s si falla. */
function unaVez(clave, fn) {
  if (S.ui.enCurso.has(clave)) return;
  const fallo = S.ui.fallos.get(clave);
  if (fallo && Date.now() - fallo < 3000) return;
  S.ui.enCurso.add(clave);
  Promise.resolve().then(fn)
    .then(() => S.ui.fallos.delete(clave))
    .catch((err) => { S.ui.fallos.set(clave, Date.now()); console.error(`[${clave}]`, err); })
    .finally(() => { S.ui.enCurso.delete(clave); programarRender(); });
}

async function fijarCorte(estado) {
  await set(rf('estadoCorte'), { ...estado, id: nuevoId(), ts: ahora() });
}
async function limpiarCorte(idEsperado = null) {
  await runTransaction(rf('estadoCorte'), (e) => {
    if (idEsperado && e && e.id !== idEsperado) return undefined;
    return { tipo: 'ninguno', id: nuevoId() };
  });
}

async function terminarJuego() {
  if (!await confirmar('¿Terminar el juego?', 'Se borrarán todas las preguntas, jugadores y votos de esta sala.', 'Sí, terminar', 'btn-peligro')) return;
  if (!await confirmar('⚠️ Confirmación final', 'Esto NO se puede deshacer. ¿Vaciar la base de datos de la sala?', '🛑 Vaciar y terminar', 'btn-peligro')) return;
  const pin = S.pin;
  cancelarPresencia();
  // 1) Desactivar: los celulares pierden acceso de lectura y cancelan su presencia.
  await update(ref(S.db, `salas/${pin}/meta`), { activa: false });
  await new Promise((res) => setTimeout(res, 1500));
  // 2) Borrar todo el nodo de la sala.
  await remove(ref(S.db, `salas/${pin}`));
  localStorage.removeItem(LS_SESION);
  dejarTodo();
  S.pin = null; S.modo = null; S.d = vaciarDatos();
  toast('Sala eliminada. ¡Gracias por jugar!');
  programarRender();
}

// ==========================================================================
// 13. ACCIONES DEL JUGADOR
// ==========================================================================
async function unirse() {
  const pin = ($('#in-pin')?.value || '').trim();
  const nombre = limpiarNombre($('#in-nombre')?.value);
  if (!/^\d{4}$/.test(pin)) throw errorUsuario('El PIN debe tener 4 dígitos.');
  if (nombre.length < 2) throw errorUsuario('Escribe tu nombre (mínimo 2 letras).');
  let meta;
  try { meta = (await get(ref(S.db, `salas/${pin}/meta`))).val(); } catch { meta = null; }
  if (!meta) throw errorUsuario('No existe una sala activa con ese PIN.');
  const jug = (await get(ref(S.db, `salas/${pin}/jugadores`))).val() || {};
  const repetido = Object.entries(jug).some(([id, j]) => id !== S.uid && j?.nombre?.toLowerCase() === nombre.toLowerCase());
  if (repetido) throw errorUsuario('Ese nombre ya está en uso en la sala. Usa otro.');
  await update(ref(S.db, `salas/${pin}/jugadores/${S.uid}`), {
    nombre, unido: jug[S.uid]?.unido || serverTimestamp(), ultimaVez: serverTimestamp(),
  });
  S.pin = pin; S.modo = 'jugador'; S.expulsado = false;
  guardarSesion({ modo: 'jugador', pin, nombre });
  cargarMisPreguntas();
  suscribirSala();
  mantenerPantalla();
  vibrar(60);
}

async function guardarPregunta() {
  const texto = ($('#in-texto')?.value || '').replace(/\s+/g, ' ').trim();
  const tipo = S.ui.tipo; const respuesta = S.ui.respuesta;
  if (texto.length < 5) throw errorUsuario('Escribe la pregunta (mínimo 5 caracteres).');
  if (!respuesta) throw errorUsuario('Marca cuál es la respuesta correcta.');
  const f = S.d.fabrica;
  if (!f?.abierta || ahora() >= f.finTs) throw errorUsuario('La fábrica ya cerró.');
  const nuevo = push(rf('preguntas'));
  await set(nuevo, {
    texto, tipo, respuestaCorrecta: respuesta, autorId: S.uid,
    autorNombre: S.d.jugadores[S.uid]?.nombre || 'Anónimo', usada: false, creada: serverTimestamp(),
  });
  S.ui.misPreguntas.push({ texto, tipo, respuesta });
  localStorage.setItem(LS_MIS_PREGUNTAS + S.pin, JSON.stringify(S.ui.misPreguntas));
  $('#in-texto').value = '';
  S.ui.respuesta = null;
  vibrar(40);
  toast('✅ Pregunta guardada. ¡Otra!');
}

async function abrirSugerencias() {
  const html = Object.keys(TIPOS).map((t) => `
    <h3>${TIPOS[t].icono} ${esc(TIPOS[t].nombre)}</h3>
    <div class="lista-sugerencias">${BANCO_SUGERENCIAS.map((s, i) => (s.tipo === t
      ? `<button class="sugerencia" data-modal-valor="${i}">${esc(s.texto)}</button>` : '')).join('')}</div>`).join('');
  const v = await abrirModal({ titulo: '🌶️ Banco de sugerencias', html, botones: [{ texto: 'Cerrar', valor: '', clase: 'btn-fantasma' }] });
  const s = BANCO_SUGERENCIAS[Number(v)];
  if (v === '' || !s) return;
  S.ui.tipo = s.tipo; S.ui.respuesta = null;
  const ta = $('#in-texto'); if (ta) ta.value = s.texto;
  programarRender();
  toast('Ahora marca la respuesta correcta 👇');
}

async function votar(valor) {
  const r = S.d.ronda;
  if (!r || r.fase !== 'votacion') return;
  await set(rf(`votos/${r.id}/${S.uid}`), valor);
  vibrar(40);
}

async function elegirOpcion(k) {
  const r = S.d.ronda;
  if (!await confirmar(`¿Elegir Opción ${k}?`, `"${r.opciones?.[k]}". Tu decisión es definitiva.`, `⚖️ Sí, Opción ${k}`)) return;
  await set(rf(`acciones/${r.id}/acusador/eleccion`), k);
  vibrar(80);
}

async function llamarTestigo(id) {
  const r = S.d.ronda;
  if (!await confirmar('¿Llamar a este Testigo?', `${nombreDe(id)} subirá al estrado a declarar.`, '📣 Llamar')) return;
  await set(rf(`acciones/${r.id}/acusador/testigoId`), id);
  S.ui.testigoAbierto = false;
}

async function salirSala() {
  if (!await confirmar('¿Salir de la sala?', 'Podrás volver a entrar con el mismo PIN.', 'Salir', 'btn-peligro')) return;
  cancelarPresencia();
  try { await remove(rf(`jugadores/${S.uid}`)); } catch { /* si ya no existe, da igual */ }
  dejarTodo();
  localStorage.removeItem(LS_SESION);
  S.pin = null; S.modo = null; S.d = vaciarDatos();
  history.replaceState(null, '', location.pathname);
}

// ==========================================================================
// 14. MAPA DE ACCIONES (delegación de eventos: data-accion="...")
// ==========================================================================
const ACCIONES = {
  // Generales
  crearSala,
  irRegistro: () => { S.modo = 'jugador'; S.pin = null; S.expulsado = false; },
  volverInicio: () => {
    dejarTodo(); S.modo = null; S.pin = null; S.salaCerrada = false; S.expulsado = false; S.d = vaciarDatos();
    history.replaceState(null, '', location.pathname);
  },
  alternarTema: () => aplicarTema(document.documentElement.dataset.tema === 'claro' ? 'oscuro' : 'claro'),

  // Tablet
  elegirNovio: ({ id }) => update(rf('meta'), { novioId: S.d.meta.novioId === id ? null : id }),
  expulsar: async ({ id }) => {
    if (await confirmar('¿Sacar de la sala?', `${nombreDe(id)} saldrá de la sala.`, 'Sacar', 'btn-peligro')) {
      const cambios = { [`jugadores/${id}`]: null };
      if (S.d.meta.novioId === id) cambios['meta/novioId'] = null;
      await update(rf(), cambios);
    }
  },
  abrirFabrica,
  finalizarFabrica: async () => { if (await confirmar('¿Finalizar ahora?', 'Se cerrará la Fábrica de Preguntas en todos los celulares.', 'Finalizar')) await cerrarFabrica(); },
  iniciarRonda: () => iniciarRonda(),
  resortear: () => iniciarRonda(S.d.ronda?.preguntaId),
  iniciarJuicio,
  tragoLentos: async () => {
    const faltan = faltanPorVotar();
    if (!faltan.length) return;
    const ids = {}; faltan.forEach((id) => { ids[id] = true; });
    await fijarCorte({ tipo: 'lentos', ids, nombres: faltan.map(nombreDe), hasta: ahora() + LENTOS_MS });
    const cambios = {}; faltan.forEach((id) => { cambios[`tragos/${id}`] = (S.d.tragos?.[id] || 0) + 1; });
    await update(rf(), cambios);
  },
  forzarCierre: cerrarVotacion,
  togglePrivado: () => { S.ui.privadoVisible = !S.ui.privadoVisible; },
  ningunaCorrecta: async () => {
    if (await confirmar('⚡ ¿Ninguna es correcta?', 'Todos fondean menos el Testigo. Se termina la ronda.', '⚡ Dictar sentencia', 'btn-peligro')) await dictarVeredicto('ninguna');
  },
  anularRonda: async () => {
    if (!await confirmar('¿Anular la ronda?', 'La pregunta vuelve al banco sin usarse. Úsalo si un abogado se desconectó.', 'Anular', 'btn-peligro')) return;
    await update(rf(), { 'ronda/fase': 'anulada', 'meta/fase': 'control' });
  },
  terminarJuego,
  mostrarQR: async () => {
    const p = abrirModal({ titulo: `Únete · PIN ${S.pin}`, html: '<div class="qr-caja" id="qr-modal"></div>', botones: [{ texto: 'Cerrar', valor: '', clase: 'btn-primario' }] });
    pintarQR($('#qr-modal'), 280);
    await p;
  },
  // Poderes del Juez
  desacato: async () => {
    const lista = jugadoresLista();
    const html = `<div class="grid-nombres">${lista.map((j) => `<button class="opcion" data-modal-valor="${j.id}">${esc(j.nombre)}</button>`).join('')}</div>`;
    const id = await abrirModal({ titulo: '🔨 ¿Quién está en desacato?', html, botones: [{ texto: 'Cancelar', valor: '', clase: 'btn-fantasma' }] });
    if (!id || !S.d.jugadores[id]) return;
    await fijarCorte({ tipo: 'desacato', jugadorId: id, nombre: nombreDe(id) });
    await update(rf(), { [`tragos/${id}`]: (S.d.tragos?.[id] || 0) + 1 });
  },
  silencio: () => fijarCorte({ tipo: 'silencio', hasta: ahora() + SILENCIO_MS }),
  receso: () => fijarCorte({ tipo: 'receso' }),
  levantarCorte: () => limpiarCorte(),

  // Jugador
  unirse,
  salirSala,
  tipoPregunta: ({ tipo }) => { S.ui.tipo = tipo; S.ui.respuesta = null; },
  respuesta: ({ valor }) => { S.ui.respuesta = valor; },
  abrirSugerencias,
  sugerenciaAlAzar: () => {
    const s = alAzar(BANCO_SUGERENCIAS);
    S.ui.tipo = s.tipo; S.ui.respuesta = null;
    const ta = $('#in-texto'); if (ta) ta.value = s.texto;
    vibrar(30);
    toast('🔥 Ahora marca la respuesta correcta 👇');
  },
  guardarPregunta,
  voltearCarta: (_, el) => {
    if (el.classList.contains('volteada')) return;
    el.classList.add('volteada');
    vibrar(el.classList.contains('rol-juez') ? [300, 100, 300] : 60);
  },
  votar: ({ valor }) => votar(valor),
  elegirOpcion: ({ opcion }) => elegirOpcion(opcion),
  toggleTestigo: () => { S.ui.testigoAbierto = !S.ui.testigoAbierto; },
  llamarTestigo: ({ id }) => llamarTestigo(id),
  marcar: async ({ rol, n }) => { await set(rf(`acciones/${S.d.ronda.id}/${rol}/marcas/${n}`), true); vibrar(30); },
  cerrarSenuelo: ({ rid }) => { S.ui.notificados.add(`senuelo-visto-${rid}`); },
};

document.addEventListener('click', async (e) => {
  const modalBtn = e.target.closest('[data-modal-valor]');
  if (modalBtn) { cerrarModal(modalBtn.dataset.modalValor); return; }
  if (e.target.id === 'modal') { cerrarModal(''); return; }
  const el = e.target.closest('[data-accion]');
  if (!el || el.disabled) return;
  const fn = ACCIONES[el.dataset.accion];
  if (!fn) return;
  e.preventDefault();
  if (el.dataset.ocupado) return;          // anti doble toque
  el.dataset.ocupado = '1';
  try {
    await fn({ ...el.dataset }, el);
  } catch (err) {
    manejarError(err, el.dataset.accion);
  } finally {
    delete el.dataset.ocupado;
    programarRender();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#modal').classList.contains('visible')) cerrarModal('');
  if (e.key === 'Enter' && e.target.matches('#in-pin, #in-nombre')) {
    e.preventDefault();
    $('[data-accion="unirse"]')?.click();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.pin) mantenerPantalla();
});

// ==========================================================================
// 15. ARRANQUE
// ==========================================================================
async function reanudar(sesion) {
  const pin = sesion.pin;
  if (sesion.modo === 'tablet') {
    try {
      const meta = (await get(ref(S.db, `salas/${pin}/meta`))).val();
      if (meta && meta.hostUid === S.uid && meta.activa) {
        S.pin = pin; S.modo = 'tablet';
        suscribirSala(); mantenerPantalla();
        return true;
      }
    } catch { /* sala inexistente */ }
  } else {
    try {
      const yo = (await get(ref(S.db, `salas/${pin}/jugadores/${S.uid}`))).val();
      if (yo) {
        S.pin = pin; S.modo = 'jugador';
        cargarMisPreguntas();
        suscribirSala(); mantenerPantalla();
        return true;
      }
    } catch { /* sala inexistente o cerrada */ }
  }
  localStorage.removeItem(LS_SESION);
  return false;
}

async function arrancar() {
  aplicarTema(localStorage.getItem(LS_TEMA) || 'oscuro');
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW', e));
  }

  let config = firebaseConfig;
  if (USAR_EMULADOR) {
    config = {
      apiKey: 'demo-key', authDomain: 'demo-tribunal.firebaseapp.com', projectId: 'demo-tribunal',
      databaseURL: 'https://demo-tribunal-default-rtdb.firebaseio.com', appId: '1:1:web:1',
    };
  } else if (!config.apiKey || config.apiKey.startsWith('PEGA_') || !/^https:\/\//.test(config.databaseURL || '') || config.databaseURL.includes('TU-PROYECTO')) {
    S.errorFatal = 'No encontré credenciales válidas en firebaseConfig.';
    render();
    return;
  }

  try {
    const app = initializeApp(config);
    S.auth = getAuth(app);
    S.db = getDatabase(app);
    if (USAR_EMULADOR) {
      connectAuthEmulator(S.auth, `http://${location.hostname}:9099`, { disableWarnings: true });
      connectDatabaseEmulator(S.db, location.hostname, 9000);
    }
    onValue(ref(S.db, '.info/serverTimeOffset'), (s) => { S.offset = Number(s.val()) || 0; });
    S.uid = await new Promise((resolve, reject) => {
      const stop = onAuthStateChanged(S.auth, (u) => {
        if (u) { stop(); resolve(u.uid); }
      }, reject);
      signInAnonymously(S.auth).catch(reject);
    });
  } catch (err) {
    console.error(err);
    S.errorFatal = `No se pudo iniciar sesión anónima en Firebase (${err?.code || err?.message}). ¿Activaste el proveedor "Anónimo"?`;
    render();
    return;
  }

  const params = new URLSearchParams(location.search);
  const salaQR = params.get('sala');
  const sesion = leerSesion();
  if (salaQR && /^\d{4}$/.test(salaQR)) {
    // Entró por QR: directo al registro de jugador (o reanuda si ya estaba dentro).
    S.pinSugerido = salaQR;
    if (!(sesion?.modo === 'jugador' && sesion.pin === salaQR && await reanudar(sesion))) {
      S.modo = 'jugador';
    }
  } else if (sesion?.pin) {
    await reanudar(sesion);
  }
  S.listo = true;
  render();

  // Reloj maestro: cuentas regresivas, expiraciones y automatismos de la tablet.
  setInterval(() => {
    hostProcesar();
    render();
  }, 500);
}

arrancar();

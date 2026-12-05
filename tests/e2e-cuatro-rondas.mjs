import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import fs from 'fs';
const BASE = 'http://localhost:8080/index.html';
const NM = '/home/claude/test/node_modules';
const MAP = {
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js': `${NM}/firebase/firebase-app.js`,
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js': `${NM}/firebase/firebase-auth.js`,
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js': `${NM}/firebase/firebase-database.js`,
  'https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js': `${NM}/qrcodejs/qrcode.min.js`,
  'https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/dist/confetti.browser.min.js': `${NM}/canvas-confetti/dist/confetti.browser.js`,
};
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const errores = [];
async function nueva(nombre, vp) {
  const ctx = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
  await ctx.route(/^https:\/\/(www\.gstatic\.com|cdn\.jsdelivr\.net|fonts\.)/, (route) => {
    const f = MAP[route.request().url()];
    if (f) return route.fulfill({ path: f, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } });
    return route.abort();
  });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error' && !/fonts|ERR_FAILED/.test(m.text())) errores.push(`[${nombre}] ${m.text()}`); });
  p.on('pageerror', (e) => errores.push(`[${nombre}] PAGEERROR ${e.message}`));
  p.nombre = nombre;
  return p;
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (p, n) => p.screenshot({ path: `/home/claude/test/shots/${n}.png` });
async function click(p, sel) { await p.locator(sel).first().click({ timeout: 10000, force: /levantarCorte|ningunaCorrecta/.test(sel) }); }
async function confirmar(p) { await click(p, '[data-modal-valor="si"]'); }

const tablet = await nueva('tablet', { width: 1180, height: 820 });
await tablet.goto(`${BASE}?emu`);
await click(tablet, '[data-accion="crearSala"]');
await tablet.waitForSelector('.pin-gigante');
const pin = (await tablet.textContent('.pin-gigante')).trim();
console.log('PIN', pin);
await esperar(800); await shot(tablet, '01-tablet-lobby');

const nombres = ['Novio', 'Ana', 'Beto', 'Carlos', 'Dani', 'Eli'];
const jug = {};
for (const n of nombres) {
  const p = await nueva(n, { width: 390, height: 844 });
  await p.goto(`${BASE}?sala=${pin}&emu`);
  await p.waitForSelector('#in-nombre');
  await p.fill('#in-nombre', n);
  await click(p, '[data-accion="unirse"]');
  await p.waitForSelector('.cabecera-jugador');
  jug[n] = p;
}
await shot(jug.Ana, '02-jugador-lobby');
await tablet.waitForFunction(() => document.querySelectorAll('#d-lista .jugador').length === 6);
// Elegir Novio
const filaNovio = tablet.locator('#d-lista .jugador', { hasText: 'Novio' });
await filaNovio.locator('[data-accion="elegirNovio"]').click();
await tablet.waitForSelector('[data-accion="abrirFabrica"]');
await shot(tablet, '03-tablet-lobby-novio');
await click(tablet, '[data-accion="abrirFabrica"]');
await tablet.waitForSelector('.reloj.gigante');

// Fábrica: cada quien crea preguntas
for (const n of nombres) {
  const p = jug[n];
  await p.waitForSelector('#in-texto');
  const veces = n === 'Ana' ? 2 : 1;
  for (let i = 0; i < veces; i++) {
    await click(p, '[data-accion="sugerenciaAlAzar"]');
    await esperar(150);
    await click(p, '#d-respuesta [data-accion="respuesta"]');
    await esperar(100);
    await click(p, '[data-accion="guardarPregunta"]');
    await esperar(400);
  }
}
// Una pregunta manual tipo "quien"
{ const p = jug.Beto; await click(p, '[data-tipo="quien"]'); await p.fill('#in-texto', '¿Quién de los presentes paga la cuenta hoy?'); await esperar(100);
  await p.locator('#d-respuesta [data-accion="respuesta"]', { hasText: 'Carlos' }).click(); await click(p, '[data-accion="guardarPregunta"]'); await esperar(400); }
await shot(jug.Beto, '04-jugador-fabrica');
await esperar(600);
const kpi = await tablet.textContent('#d-kpis');
console.log('KPIs fabrica:', kpi.replace(/\s+/g, ' '));
await shot(tablet, '05-tablet-fabrica');
await click(tablet, '[data-accion="finalizarFabrica"]'); await confirmar(tablet);
await tablet.waitForSelector('[data-accion="iniciarRonda"]');

async function rolDe(p) {
  await p.waitForSelector('.carta-rol', { timeout: 10000 }).catch(() => null);
  const cls = await p.getAttribute('.carta-rol', 'class').catch(() => '');
  const m = /rol-(\w+)/.exec(cls || ''); return m ? m[1] : null;
}
async function jugarRonda(n, modo) {
  await click(tablet, '[data-accion="iniciarRonda"]');
  await tablet.waitForSelector('[data-accion="iniciarJuicio"]');
  const roles = {};
  for (const nm of nombres) roles[nm] = await rolDe(jug[nm]);
  console.log(`Ronda ${n} roles:`, JSON.stringify(roles));
  if (roles.Novio !== 'novio') {
    for (const nm of nombres) await shot(jug[nm], `dbg-${nm}`);
    await shot(tablet, 'dbg-tablet');
    for (const nm of nombres) console.log(nm, (await jug[nm].textContent('#app')).replace(/\s+/g,' ').slice(0,150));
    throw new Error('El Novio recibió un rol!');
  }
  const por = (r) => nombres.find((x) => roles[x] === r);
  const juez = jug[por('juez')]; const acu = jug[por('acusador')]; const def = jug[por('defensor')];
  await juez.click('.carta-rol'); await esperar(900);
  if (n === 1) { await shot(juez, '06-juez-carta'); await shot(tablet, '07-tablet-sorteo'); }
  const tabletTxt = await tablet.textContent('#app');
  if (tabletTxt.includes(por('juez')) && n === 1) console.log('AVISO: nombre del juez aparece en tablet?');
  await click(tablet, '[data-accion="iniciarJuicio"]');
  await tablet.waitForSelector('.monitor');
  // Votos
  const votantes = [];
  for (const nm of nombres) {
    const p = jug[nm];
    await p.waitForSelector('#d-zona', { timeout: 10000 });
    await esperar(200);
    if (await p.locator('[data-accion="votar"]').count()) votantes.push(nm);
  }
  console.log('Pueden votar:', votantes.join(','));
  const quienesVotan = modo === 'lentos' ? votantes.slice(0, 2) : votantes;
  for (const nm of quienesVotan) await click(jug[nm], '[data-accion="votar"]');
  if (n === 1) { await esperar(500); await shot(jug[quienesVotan[0]], '08-jugador-votado'); }
  if (modo === 'lentos') {
    await esperar(1500); await shot(tablet, '09-tablet-monitor');
    console.log('Esperando 30 s del monitor…');
    await tablet.waitForSelector('[data-accion="tragoLentos"]', { timeout: 40000 });
    await click(tablet, '[data-accion="tragoLentos"]');
    const lento = jug[votantes[votantes.length - 1]];
    await lento.waitForSelector('#corte.visible');
    await shot(lento, '10-lento-congelado');
    await click(tablet, '[data-accion="forzarCierre"]');
    // probar voto tardío rechazado
  }
  await acu.waitForSelector('.grid-ab', { timeout: 15000 });
  await shot(tablet, `11-tablet-deliberacion-r${n}`);
  // Señuelo
  for (const nm of nombres) if (await jug[nm].locator('.senuelo-carta').count()) { console.log('Señuelo:', nm); if (n === 1) await shot(jug[nm], '12-senuelo'); }
  if (modo === 'testigo' || modo === 'rayo') {
    await click(acu, '[data-accion="toggleTestigo"]');
    await acu.waitForSelector('[data-accion="llamarTestigo"]');
    const cands = await acu.locator('[data-accion="llamarTestigo"]').allTextContents();
    console.log('Candidatos testigo:', cands.join(','));
    if (cands.includes(por('juez')) || cands.includes('Novio') || cands.includes(por('acusador')) || cands.includes(por('defensor'))) throw new Error('Candidato de testigo inválido');
    let elegido = cands[0];
    if (modo === 'rayo') {
      const autor = (await tablet.textContent('.contenido-privado')).match(/Autor de la pregunta: (.+)$/m)?.[1]?.trim();
      console.log('Autor (privado tablet):', autor);
      if (cands.includes(autor)) elegido = autor; else console.log('autor no es candidato; uso', elegido);
    }
    await acu.locator('[data-accion="llamarTestigo"]', { hasText: elegido }).first().click(); await confirmar(acu);
    await def.waitForSelector('[data-accion="marcar"]');
    await shot(tablet, `13-tablet-interrogatorio-r${n}`);
    if (modo === 'rayo' && await tablet.locator('[data-accion="ningunaCorrecta"]').count()) {
      await click(tablet, '[data-accion="ningunaCorrecta"]'); await confirmar(tablet);
    } else {
      for (let i = 1; i <= 3; i++) { await click(def, `[data-accion="marcar"][data-n="${i}"]`); await esperar(250); }
      await acu.waitForSelector('[data-accion="marcar"]');
      for (let i = 1; i <= 3; i++) { await click(acu, `[data-accion="marcar"][data-n="${i}"]`); await esperar(250); }
      await click(acu, '[data-accion="elegirOpcion"][data-opcion="A"]'); await confirmar(acu);
    }
  } else {
    await click(acu, '[data-accion="elegirOpcion"][data-opcion="B"]'); await confirmar(acu);
  }
  await tablet.waitForSelector('.sentencia', { timeout: 15000 });
  await esperar(1200);
  console.log(`Sentencia r${n}:`, (await tablet.textContent('.sentencia')).replace(/\s+/g, ' ').trim());
  await shot(tablet, `14-tablet-sentencia-r${n}`);
  if (n === 1) for (const nm of nombres) if (await jug[nm].locator('.me-toca').count()) { await shot(jug[nm], '15-jugador-me-toca'); break; }
}
await jugarRonda(1, 'testigo');
// Poderes del Juez
await click(tablet, '[data-accion="silencio"]');
await jug.Ana.waitForSelector('#corte.visible'); await shot(jug.Ana, '16-silencio');
await jug.Ana.waitForFunction(() => !document.querySelector('#corte').classList.contains('visible'), null, { timeout: 10000 }); console.log('Silencio se levantó solo ✓');
await click(tablet, '[data-accion="desacato"]'); await tablet.locator('#modal [data-modal-valor]', { hasText: 'Beto' }).click();
await jug.Beto.waitForSelector('.corte-caja.soy-yo'); await shot(jug.Beto, '17-desacato'); await shot(tablet, '18-tablet-desacato');
await click(tablet, '[data-accion="levantarCorte"]'); await jug.Beto.waitForFunction(() => !document.querySelector('#corte').classList.contains('visible')); console.log('Desacato levantado ✓');
await click(tablet, '[data-accion="receso"]'); await jug.Eli.waitForSelector('.tipo-receso'); await shot(jug.Eli, '19-receso');
await click(tablet, '[data-accion="levantarCorte"]'); await jug.Eli.waitForFunction(() => !document.querySelector('#corte').classList.contains('visible')); console.log('Receso levantado ✓');

// Reconexión: un jugador recarga en plena ronda
await jugarRonda(2, 'directo');
await jug.Dani.reload(); await jug.Dani.waitForSelector('.cabecera-jugador'); console.log('Dani recargó y reanudó ✓');
await tablet.reload(); await tablet.waitForSelector('[data-accion="iniciarRonda"]'); console.log('Tablet recargó y reanudó ✓');
await jugarRonda(3, 'lentos');
await jugarRonda(4, 'rayo');
// Ajustar preguntas
await click(tablet, '[data-accion="abrirFabrica"]'); await jug.Ana.waitForSelector('#in-texto'); console.log('Fábrica reabierta en celulares ✓');
await click(tablet, '[data-accion="finalizarFabrica"]'); await confirmar(tablet);
await tablet.waitForSelector('[data-accion="terminarJuego"]');
await shot(jug.Ana, '20-inicio-claro');
fs.writeFileSync('/home/claude/test/pin.txt', pin);
console.log('ERRORES:', errores.length ? errores.join('\n') : 'ninguno');
// Terminar
await click(tablet, '[data-accion="terminarJuego"]'); await confirmar(tablet); await esperar(300); await confirmar(tablet);
await jug.Ana.waitForSelector('text=Se levanta la sesión', { timeout: 15000 });
console.log('Celular vio sala cerrada ✓');
await tablet.waitForSelector('[data-accion="crearSala"]', { timeout: 10000 });
await shot(tablet, '21-tablet-inicio');
console.log('ERRORES FINALES:', errores.length ? errores.join('\n') : 'ninguno');
await browser.close();

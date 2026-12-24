'use strict';

const config = require('../config');

/**
 * Vista del panel (HTML server-side).
 * El dashboard usa JS del lado del cliente para refrescar desde la API.
 */

function esc(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NAV_ICONS = {
  dash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
  hist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>',
  numbers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.9.34 1.77.66 2.6a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.48-1.23a2 2 0 0 1 2.11-.45c.83.32 1.7.54 2.6.66A2 2 0 0 1 22 16.92z"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  superflex: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6 6.5h.01M6 17.5h.01M10 6.5h8M10 17.5h8"/></svg>',
  rifas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2m0 10v2m0-8v2"/></svg>',
  cashclosing: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/><path d="M6 15h4"/></svg>',
  cartera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
  schednew: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M12 14v4m-2-2h4"/></svg>',
  sched: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
};

function navLinks(active, auth) {
  const role = auth && auth.role;
  const isAdmin = role === 'admin';
  const isCartera = role === 'cartera';
  const groups = [];
  if (isAdmin) {
    groups.push({
      label: 'Operación',
      items: [
        ['/', 'dash', 'Dashboard'],
        ['/history', 'hist', 'Historial'],
        ['/schedules/new', 'schednew', 'Programar traslado'],
        ['/schedules', 'sched', 'Programaciones'],
      ],
    });
    groups.push({
      label: 'Automatizaciones',
      items: [
        ['/superflex', 'superflex', 'SuperFlex / Papelería'],
        ['/rifas-loterias', 'rifas', 'Loterías Rifas y Tómbolas'],
        ['/cierre-cajas', 'cashclosing', 'Cierre y Apertura de Cajas'],
        ['/cartera', 'cartera', 'Cartera (Oracle BNET)'],
      ],
    });
    groups.push({
      label: 'Administración',
      items: [
        ['/numbers', 'numbers', 'Números autorizados'],
        ['/users', 'users', 'Usuarios'],
      ],
    });
  } else if (isCartera) {
    groups.push({
      label: 'Módulo Cartera',
      items: [['/cartera', 'cartera', 'Cartera (Oracle BNET)']],
    });
  } else {
    groups.push({
      label: 'Programación',
      items: [
        ['/schedules/new', 'schednew', 'Programar traslado'],
        ['/schedules', 'sched', 'Mis programaciones'],
      ],
    });
  }
  return groups
    .map(
      (g) =>
        `<div class="nav-group"><div class="nav-group-label">${g.label}</div>${g.items
          .map(
            ([href, key, label]) =>
              `<a href="${href}" class="nav-item${active === key ? ' active' : ''}"><span class="nav-ico">${NAV_ICONS[key] || ''}</span><span class="nav-txt">${label}</span></a>`
          )
          .join('')}</div>`
    )
    .join('');
}

function userInitials(name) {
  const clean = String(name || 'U').trim();
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

function layout(title, body, active, auth) {
  const role = auth && auth.role;
  const brandHref = role === 'admin' ? '/' : role === 'cartera' ? '/cartera' : '/schedules';
  const roleLabel =
    role === 'admin' ? 'Administrador' : role === 'cartera' ? 'Cartera' : 'Programador';
  const roleClass =
    role === 'admin' ? 'role-admin' : role === 'cartera' ? 'role-cartera' : 'role-scheduler';
  const userChip = auth
    ? `<div class="user-chip">
        <div class="avatar">${esc(userInitials(auth.username))}</div>
        <div class="user-meta">
          <span class="user-name">${esc(auth.username)}</span>
          <span class="role-pill ${roleClass}">${roleLabel}</span>
        </div>
        <a href="/logout" class="logout-btn" title="Cerrar sesión">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          <span>Salir</span>
        </a>
      </div>`
    : '';
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Bot Operativo</title>
<style>
  :root {
    --bg:#070b14;
    --bg-elev:#0b1120;
    --surface:#0d1424;
    --card:#111b2e;
    --card-2:#162238;
    --line:rgba(148,163,184,0.14);
    --line-strong:rgba(148,163,184,0.24);
    --txt:#f1f5f9;
    --txt-soft:#cbd5e1;
    --muted:#94a3b8;
    --green:#22c55e;
    --red:#ef4444;
    --amber:#f59e0b;
    --blue:#3b82f6;
    --cyan:#06b6d4;
    --indigo:#6366f1;
    --radius:14px;
    --radius-sm:9px;
    --shadow:0 12px 32px rgba(2,6,23,0.45);
    --sidebar-w:268px;
  }
  * { box-sizing:border-box }
  html, body { height:100% }
  body {
    margin:0;
    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Inter,sans-serif;
    background:
      radial-gradient(900px 520px at 8% -10%, rgba(59,130,246,0.13), transparent 60%),
      radial-gradient(760px 440px at 96% 0%, rgba(99,102,241,0.10), transparent 55%),
      var(--bg);
    color:var(--txt);
    -webkit-font-smoothing:antialiased;
    line-height:1.45;
  }
  ::-webkit-scrollbar { width:8px; height:8px }
  ::-webkit-scrollbar-track { background:rgba(15,23,42,0.5) }
  ::-webkit-scrollbar-thumb { background:rgba(148,163,184,0.24); border-radius:999px }
  ::-webkit-scrollbar-thumb:hover { background:rgba(148,163,184,0.4) }

  .app-shell { display:flex; min-height:100vh; width:100% }
  .sidebar {
    width:var(--sidebar-w);
    flex-shrink:0;
    position:fixed;
    inset:0 auto 0 0;
    z-index:45;
    display:flex;
    flex-direction:column;
    background:linear-gradient(180deg, rgba(11,17,32,0.98) 0%, rgba(8,13,25,0.99) 100%);
    border-right:1px solid var(--line);
    backdrop-filter:blur(12px);
    transition:transform .22s ease;
  }
  .brand {
    display:flex;
    align-items:center;
    gap:12px;
    padding:18px 20px;
    text-decoration:none;
    border-bottom:1px solid var(--line);
  }
  .brand-mark {
    width:38px; height:38px; border-radius:11px; flex-shrink:0;
    display:flex; align-items:center; justify-content:center;
    background:linear-gradient(135deg,#2563eb 0%,#4f46e5 100%);
    box-shadow:0 8px 22px rgba(37,99,235,0.35), inset 0 1px 0 rgba(255,255,255,0.28);
    color:#fff;
  }
  .brand-mark svg { width:20px; height:20px }
  .brand-copy { display:flex; flex-direction:column; min-width:0 }
  .brand-title { font-size:15px; font-weight:800; color:#fff; letter-spacing:-0.01em }
  .brand-sub { font-size:11px; font-weight:600; color:#64748b; letter-spacing:0.06em; text-transform:uppercase; margin-top:1px }

  .sidebar-nav {
    flex:1;
    overflow-y:auto;
    padding:14px 12px 18px;
  }
  .nav-group { margin-bottom:18px }
  .nav-group:last-child { margin-bottom:4px }
  .nav-group-label {
    padding:0 12px 6px;
    font-size:10.5px;
    font-weight:700;
    letter-spacing:0.09em;
    text-transform:uppercase;
    color:#64748b;
  }
  .nav-item {
    position:relative;
    display:flex;
    align-items:center;
    gap:10px;
    padding:9px 12px;
    margin-bottom:3px;
    border-radius:10px;
    color:var(--txt-soft);
    text-decoration:none;
    font-size:13.5px;
    font-weight:600;
    transition:background .15s ease, color .15s ease, border-color .15s ease, transform .12s ease;
    border:1px solid transparent;
  }
  .nav-ico { width:18px; height:18px; display:inline-flex; align-items:center; justify-content:center; color:#64748b; flex-shrink:0; transition:color .15s ease }
  .nav-ico svg { width:17px; height:17px }
  .nav-txt { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
  .nav-item:hover { background:rgba(30,41,59,0.7); color:#fff; border-color:rgba(148,163,184,0.12) }
  .nav-item:hover .nav-ico { color:#93c5fd }
  .nav-item.active {
    background:linear-gradient(90deg, rgba(37,99,235,0.22) 0%, rgba(59,130,246,0.08) 100%);
    color:#fff;
    border-color:rgba(59,130,246,0.34);
    box-shadow:inset 0 1px 0 rgba(255,255,255,0.06);
  }
  .nav-item.active::before {
    content:'';
    position:absolute;
    left:-12px;
    top:8px;
    bottom:8px;
    width:3px;
    border-radius:0 4px 4px 0;
    background:linear-gradient(180deg,#60a5fa,#3b82f6);
  }
  .nav-item.active .nav-ico { color:#60a5fa }

  .sidebar-foot {
    padding:12px 16px;
    border-top:1px solid var(--line);
    display:flex;
    align-items:center;
    gap:8px;
    font-size:11.5px;
    color:#64748b;
  }
  .live-dot {
    width:8px; height:8px; border-radius:999px; background:var(--green);
    box-shadow:0 0 0 3px rgba(34,197,94,0.18);
    flex-shrink:0;
  }
  .sidebar-backdrop {
    display:none;
    position:fixed;
    inset:0;
    background:rgba(2,6,23,0.68);
    backdrop-filter:blur(2px);
    z-index:40;
  }

  .app-main {
    flex:1;
    min-width:0;
    margin-left:var(--sidebar-w);
    display:flex;
    flex-direction:column;
    min-height:100vh;
  }
  .topbar {
    position:sticky;
    top:0;
    z-index:30;
    display:flex;
    align-items:center;
    justify-content:space-between;
    gap:16px;
    padding:12px 28px;
    background:rgba(9,14,26,0.82);
    backdrop-filter:blur(14px);
    border-bottom:1px solid var(--line);
  }
  .topbar-left { display:flex; align-items:center; gap:12px; min-width:0 }
  .menu-btn {
    display:none;
    width:38px; height:38px;
    align-items:center; justify-content:center;
    background:var(--card);
    border:1px solid var(--line-strong);
    color:var(--txt);
    border-radius:10px;
    cursor:pointer;
  }
  .menu-btn svg { width:19px; height:19px }
  .crumb {
    display:flex;
    align-items:center;
    gap:8px;
    min-width:0;
    font-size:13.5px;
    color:var(--muted);
  }
  .crumb-app { font-weight:700; color:#64748b; white-space:nowrap }
  .crumb-sep { color:#475569 }
  .crumb-page { font-weight:700; color:#f1f5f9; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }

  .user-chip {
    display:flex;
    align-items:center;
    gap:10px;
    padding:4px 6px 4px 8px;
    border-radius:999px;
    background:rgba(17,27,46,0.88);
    border:1px solid var(--line);
  }
  .avatar {
    width:30px; height:30px; border-radius:999px;
    display:flex; align-items:center; justify-content:center;
    font-size:11.5px; font-weight:800; color:#fff;
    background:linear-gradient(135deg,#2563eb,#7c3aed);
    flex-shrink:0;
  }
  .user-meta { display:flex; align-items:center; gap:7px; padding-right:2px }
  .user-name { font-size:13px; font-weight:700; color:var(--txt); max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  .role-pill {
    font-size:10.5px; font-weight:700; padding:2px 8px; border-radius:999px;
    text-transform:uppercase; letter-spacing:0.04em;
  }
  .role-admin { background:rgba(34,197,94,0.14); color:#86efac; border:1px solid rgba(34,197,94,0.28) }
  .role-cartera { background:rgba(245,158,11,0.14); color:#fcd34d; border:1px solid rgba(245,158,11,0.28) }
  .role-scheduler { background:rgba(59,130,246,0.14); color:#93c5fd; border:1px solid rgba(59,130,246,0.28) }
  .logout-btn {
    display:inline-flex; align-items:center; gap:5px;
    padding:6px 11px; border-radius:999px;
    background:rgba(239,68,68,0.12);
    border:1px solid rgba(239,68,68,0.24);
    color:#fca5a5; text-decoration:none;
    font-size:12px; font-weight:700;
    transition:background .15s ease, color .15s ease, border-color .15s ease;
  }
  .logout-btn svg { width:14px; height:14px }
  .logout-btn:hover { background:rgba(239,68,68,0.22); color:#fff; border-color:rgba(239,68,68,0.45) }

  main {
    width:100%;
    max-width:1280px;
    margin:0 auto;
    padding:26px 28px 42px;
  }
  h1 {
    font-size:26px;
    font-weight:800;
    letter-spacing:-0.02em;
    margin:0 0 18px;
    color:#fff;
  }
  h2 {
    font-size:15.5px;
    font-weight:700;
    letter-spacing:-0.01em;
    margin:0 0 14px;
    color:#f8fafc;
  }
  p { margin:0 0 12px }
  a { color:#60a5fa; transition:color .15s ease }
  a:hover { color:#93c5fd }
  code {
    background:rgba(15,23,42,0.85);
    border:1px solid var(--line);
    color:#bae6fd;
    padding:1px 6px;
    border-radius:6px;
    font-size:12.5px;
  }

  .cards {
    display:grid;
    grid-template-columns:repeat(auto-fit,minmax(190px,1fr));
    gap:16px;
    margin-bottom:22px;
  }
  .card {
    position:relative;
    overflow:hidden;
    background:linear-gradient(180deg, rgba(22,34,56,0.92) 0%, rgba(15,24,41,0.96) 100%);
    border:1px solid var(--line);
    border-radius:var(--radius);
    padding:20px 20px 18px;
    box-shadow:0 8px 24px rgba(2,6,23,0.32);
    transition:transform .16s ease, border-color .16s ease, box-shadow .16s ease;
  }
  .card::before {
    content:'';
    position:absolute;
    inset:0 0 auto 0;
    height:3px;
    background:linear-gradient(90deg,#3b82f6,#6366f1);
    opacity:0.85;
  }
  .card.kpi-ok::before { background:linear-gradient(90deg,#16a34a,#4ade80) }
  .card.kpi-warn::before { background:linear-gradient(90deg,#d97706,#fbbf24) }
  .card.kpi-info::before { background:linear-gradient(90deg,#0284c7,#38bdf8) }
  .card.kpi-bad::before { background:linear-gradient(90deg,#dc2626,#f87171) }
  .card.kpi-accent::before { background:linear-gradient(90deg,#4f46e5,#818cf8) }
  .card:hover { transform:translateY(-2px); border-color:var(--line-strong); box-shadow:0 14px 32px rgba(2,6,23,0.48) }
  .card .num { font-size:34px; font-weight:800; line-height:1.1; font-variant-numeric:tabular-nums; color:#fff }
  .card.kpi-ok .num { color:#4ade80 }
  .card.kpi-warn .num { color:#fbbf24 }
  .card.kpi-info .num { color:#38bdf8 }
  .card.kpi-bad .num { color:#f87171 }
  .card.kpi-accent .num { color:#a5b4fc }
  .card .lbl { color:var(--muted); font-size:12.5px; font-weight:600; margin-top:7px; text-transform:uppercase; letter-spacing:0.04em }

  .section {
    background:linear-gradient(180deg, rgba(17,27,46,0.95) 0%, rgba(13,20,36,0.98) 100%);
    border:1px solid var(--line);
    border-radius:var(--radius);
    padding:20px 22px;
    margin-bottom:20px;
    box-shadow:0 8px 24px rgba(2,6,23,0.28);
  }
  .section > h2:first-child { margin-top:0 }

  .table-wrap {
    width:100%;
    overflow-x:auto;
    border-radius:12px;
    border:1px solid var(--line);
    background:rgba(11,17,32,0.72);
  }
  table {
    width:100%;
    border-collapse:collapse;
    background:transparent;
    font-size:13.5px;
  }
  .table-wrap > table { border:none; border-radius:0 }
  main > table { border:1px solid var(--line); border-radius:12px; overflow:hidden; background:var(--card) }
  th, td {
    padding:11px 14px;
    text-align:left;
    border-bottom:1px solid var(--line);
    vertical-align:middle;
  }
  th {
    background:rgba(22,34,56,0.92);
    color:#94a3b8;
    font-weight:700;
    text-transform:uppercase;
    font-size:11px;
    letter-spacing:0.06em;
    white-space:nowrap;
  }
  tbody tr:last-child td { border-bottom:none }
  tbody tr { transition:background .12s ease }
  tbody tr:hover td { background:rgba(30,45,74,0.52) }

  .status {
    display:inline-flex;
    align-items:center;
    gap:6px;
    padding:3px 10px;
    border-radius:999px;
    font-size:11.5px;
    font-weight:700;
    letter-spacing:0.02em;
    white-space:nowrap;
  }
  .status.ok { background:rgba(34,197,94,.14); color:#4ade80; border:1px solid rgba(34,197,94,.28) }
  .status.bad { background:rgba(239,68,68,.14); color:#f87171; border:1px solid rgba(239,68,68,.28) }
  .status.warn { background:rgba(245,158,11,.14); color:#fbbf24; border:1px solid rgba(245,158,11,.28) }

  .muted { color:var(--muted); font-size:13px }
  .pill { font-size:13px }
  .error-list, #errors { margin:0; padding-left:18px }
  .error-list li, #errors li { margin-bottom:7px; font-size:13.5px; color:var(--txt-soft) }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:18px; margin-bottom:2px }
  #qr-container { background:rgba(7,11,20,0.55); border:1px dashed var(--line-strong); border-radius:12px; padding:18px }
  #qr-container img { background:#fff; padding:12px; border-radius:12px; max-width:240px; box-shadow:0 12px 30px rgba(0,0,0,0.4) }

  .badge-s, .badge-f, .badge-p, .badge-o {
    display:inline-flex; align-items:center;
    padding:2px 9px; border-radius:999px;
    font-size:11.5px; font-weight:700; white-space:nowrap;
  }
  .badge-s { background:rgba(6,182,212,.14); color:#67e8f9; border:1px solid rgba(6,182,212,.28) }
  .badge-f { background:rgba(239,68,68,.14); color:#fca5a5; border:1px solid rgba(239,68,68,.28) }
  .badge-p { background:rgba(245,158,11,.14); color:#fde68a; border:1px solid rgba(245,158,11,.28) }
  .badge-o { background:rgba(34,197,94,.14); color:#86efac; border:1px solid rgba(34,197,94,.28) }

  .st {
    display:inline-flex; align-items:center;
    padding:3px 10px; border-radius:999px;
    font-size:11.5px; font-weight:700; white-space:nowrap;
  }
  .st-SCHEDULED { background:rgba(59,130,246,.15); color:#93c5fd; border:1px solid rgba(59,130,246,.28) }
  .st-QUEUED { background:rgba(245,158,11,.15); color:#fcd34d; border:1px solid rgba(245,158,11,.28) }
  .st-PROCESSING { background:rgba(245,158,11,.20); color:#fbbf24; border:1px solid rgba(245,158,11,.35) }
  .st-SUCCESS { background:rgba(34,197,94,.15); color:#86efac; border:1px solid rgba(34,197,94,.28) }
  .st-FAILED { background:rgba(239,68,68,.15); color:#fca5a5; border:1px solid rgba(239,68,68,.28) }
  .st-CANCELLED { background:rgba(148,163,184,.15); color:#cbd5e1; border:1px solid rgba(148,163,184,.25) }

  .filters { display:flex; gap:10px; margin-bottom:16px; flex-wrap:wrap; align-items:end }
  .filters input, .filters select,
  .form-grid input, .form-grid select,
  textarea {
    background:#09101d;
    color:var(--txt);
    border:1px solid var(--line-strong);
    padding:9px 12px;
    border-radius:var(--radius-sm);
    font-size:13.5px;
    font-family:inherit;
    transition:border-color .15s ease, box-shadow .15s ease, background .15s ease;
  }
  .filters input:hover, .filters select:hover,
  .form-grid input:hover, .form-grid select:hover,
  textarea:hover { border-color:rgba(148,163,184,0.4) }
  .filters input:focus, .filters select:focus,
  .form-grid input:focus, .form-grid select:focus,
  textarea:focus {
    outline:none;
    border-color:var(--blue);
    box-shadow:0 0 0 3px rgba(59,130,246,0.22);
    background:#0c1526;
  }
  .form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:14px; align-items:end }
  .form-grid label { display:block; font-size:11.5px; font-weight:700; color:#94a3b8; margin-bottom:6px; text-transform:uppercase; letter-spacing:0.04em }
  .form-grid input, .form-grid select { width:100% }

  .btn {
    display:inline-flex;
    align-items:center;
    justify-content:center;
    gap:6px;
    background:linear-gradient(135deg,#2563eb 0%,#3b82f6 100%);
    color:#fff;
    border:1px solid rgba(96,165,250,0.28);
    padding:9px 16px;
    border-radius:var(--radius-sm);
    cursor:pointer;
    font-size:13.5px;
    font-weight:700;
    font-family:inherit;
    text-decoration:none;
    box-shadow:0 4px 14px rgba(37,99,235,0.28);
    transition:transform .12s ease, filter .15s ease, box-shadow .15s ease, background .15s ease;
    white-space:nowrap;
  }
  .btn:hover:not(:disabled) { filter:brightness(1.08); transform:translateY(-1px); box-shadow:0 7px 18px rgba(37,99,235,0.38) }
  .btn:active:not(:disabled) { transform:translateY(0) }
  .btn:disabled { opacity:0.55; cursor:not-allowed }
  .btn.secondary {
    background:#1e293b;
    border-color:var(--line-strong);
    color:#e2e8f0;
    box-shadow:none;
  }
  .btn.secondary:hover:not(:disabled) { background:#273549; box-shadow:none }
  .btn.danger {
    background:linear-gradient(135deg,#b91c1c 0%,#dc2626 100%);
    border-color:rgba(248,113,113,0.3);
    box-shadow:0 4px 14px rgba(185,28,28,0.26);
  }
  .btn.small { padding:6px 11px; font-size:12px; border-radius:7px }

  .msg { padding:11px 14px; border-radius:var(--radius-sm); margin-bottom:14px; font-size:13.5px; font-weight:600; display:none }
  .msg.ok { display:block; background:rgba(34,197,94,.14); color:#86efac; border:1px solid rgba(34,197,94,.28) }
  .msg.err { display:block; background:rgba(239,68,68,.14); color:#fca5a5; border:1px solid rgba(239,68,68,.28) }
  .row-actions { display:flex; gap:6px; flex-wrap:wrap; align-items:center }
  .inline-edit { display:none; margin-top:16px; border-top:1px solid var(--line); padding-top:18px }

  @media (max-width: 960px) {
    .sidebar { transform:translateX(-100%); box-shadow:0 20px 50px rgba(0,0,0,0.65) }
    .app-shell.nav-open .sidebar { transform:translateX(0) }
    .app-shell.nav-open .sidebar-backdrop { display:block }
    .app-main { margin-left:0 }
    .menu-btn { display:inline-flex }
    .topbar { padding:11px 16px }
    main { padding:18px 16px 32px }
    .user-name { display:none }
  }
  @media (max-width: 720px) {
    .grid2 { grid-template-columns:1fr }
    h1 { font-size:22px }
    .cards { grid-template-columns:repeat(auto-fit,minmax(145px,1fr)); gap:12px }
    .card { padding:15px }
    .card .num { font-size:28px }
    .section { padding:16px }
    .logout-btn span { display:none }
    .logout-btn { padding:6px 8px }
  }
</style>
<link rel="stylesheet" href="/picker.css">
<script src="/picker.js"></script>
</head>
<body>
<div class="app-shell" id="app-shell">
  <aside class="sidebar" id="app-sidebar">
    <a href="${brandHref}" class="brand">
      <span class="brand-mark">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5z"/><path d="M12 22V12"/><path d="m3 7 9 5 9-5"/></svg>
      </span>
      <span class="brand-copy">
        <span class="brand-title">Bot Operativo</span>
        <span class="brand-sub">SERVIRED · MULTIRED</span>
      </span>
    </a>
    <nav class="sidebar-nav" aria-label="Navegación principal">
      ${navLinks(active, auth)}
    </nav>
    <div class="sidebar-foot">
      <span class="live-dot"></span>
      <span>Panel operativo activo</span>
    </div>
  </aside>
  <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
  <div class="app-main">
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" class="menu-btn" id="menu-toggle" aria-label="Abrir menú">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
        </button>
        <div class="crumb">
          <span class="crumb-app">Bot Operativo</span>
          <span class="crumb-sep">/</span>
          <span class="crumb-page">${esc(title)}</span>
        </div>
      </div>
      ${userChip}
    </header>
    <main>${body}</main>
  </div>
</div>
<script>
(function(){
  var shell = document.getElementById('app-shell');
  var btn = document.getElementById('menu-toggle');
  var back = document.getElementById('sidebar-backdrop');
  function closeNav(){ if(shell) shell.classList.remove('nav-open'); }
  if(btn && shell){
    btn.addEventListener('click', function(){ shell.classList.toggle('nav-open'); });
  }
  if(back){ back.addEventListener('click', closeNav); }
  document.addEventListener('keydown', function(e){ if(e.key === 'Escape') closeNav(); });
  var main = document.querySelector('main');
  if(main){
    var tables = main.querySelectorAll('table');
    for(var i = 0; i < tables.length; i++){
      var t = tables[i];
      if(!t.parentElement || !t.parentElement.classList.contains('table-wrap')){
        var w = document.createElement('div');
        w.className = 'table-wrap';
        t.parentNode.insertBefore(w, t);
        w.appendChild(t);
      }
    }
  }
})();
</script>
</body>
</html>`;
}

function renderDashboard(auth) {
  const body = `
  <h1>Dashboard</h1>
  <div class="cards">
    <div class="card kpi-ok"><div class="num" id="c-success">-</div><div class="lbl">Traslados exitosos</div></div>
    <div class="card kpi-warn"><div class="num" id="c-pending">-</div><div class="lbl">Pendientes</div></div>
    <div class="card kpi-info"><div class="num" id="c-processing">-</div><div class="lbl">En proceso</div></div>
    <div class="card kpi-bad"><div class="num" id="c-failed">-</div><div class="lbl">Fallidos</div></div>
    <div class="card kpi-accent"><div class="num" id="c-today">-</div><div class="lbl">Del día</div></div>
  </div>

  <div class="grid2">
    <div class="section">
      <h2>Estado del sistema</h2>
      <table>
        <tr><td>WhatsApp</td><td id="wa-status">-</td></tr>
        <tr><td>Worker</td><td id="worker-status">-</td></tr>
        <tr><td>Navegador</td><td id="browser-status">-</td></tr>
        <tr><td>Reconexiones WhatsApp</td><td id="wa-reconn">-</td></tr>
      </table>
    </div>
    <div class="section">
      <h2>QR de WhatsApp</h2>
      <div id="qr-container" style="text-align:center;min-height:200px;display:flex;align-items:center;justify-content:center;">
        <p class="muted">Esperando QR...</p>
      </div>
    </div>
  </div>

  <div class="section">
    <h2>Direcciones MAC SuperFlex</h2>
    <p class="muted" id="sf-macs-note">Consultando entornos...</p>
    <table id="tbl-sf-macs"><thead><tr>
      <th>Empresa</th><th>Dirección MAC</th><th>TrayIcon</th><th>Sesión SuperFlex</th>
    </tr></thead><tbody><tr><td colspan="4" class="muted">cargando...</td></tr></tbody></table>
  </div>

  <div class="section">
    <h2>Errores recientes</h2>
    <ul id="errors"><li class="muted">cargando...</li></ul>
  </div>

  <script>
  async function refresh(){
    try{
      const r = await fetch('/api/dashboard'); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      document.getElementById('c-success').textContent = d.counts.success;
      document.getElementById('c-pending').textContent = d.counts.pending;
      document.getElementById('c-processing').textContent = d.counts.processing;
      document.getElementById('c-failed').textContent = d.counts.failed;
      document.getElementById('c-today').textContent = d.today;
      const st = (b,ok,warn)=> b ? \`<span class="status ok">\${ok}</span>\` : \`<span class="status \${warn?'warn':'bad'}">\${warn?'reintentando...':'desconectado'}</span>\`;
      document.getElementById('wa-status').innerHTML = st(d.whatsapp.connected,'Conectado', d.whatsapp.reconnectCount>0);
      document.getElementById('worker-status').innerHTML = d.worker.running ? '<span class="status ok">Activo</span>' : '<span class="status bad">Detenido</span>';
      document.getElementById('browser-status').innerHTML = d.browser.launched ? '<span class="status ok">Lanzado</span>' : '<span class="status warn">Inactivo</span>';
      document.getElementById('wa-reconn').textContent = d.whatsapp.reconnectCount || 0;
      const el = document.getElementById('errors');
      if(el && d.recentErrors && d.recentErrors.length){
        el.innerHTML = d.recentErrors.slice(0,8).map(e=>{
          let metaText = '';
          try{ if(e.meta) metaText = ' <span class="muted">'+esc(JSON.stringify(JSON.parse(e.meta)))+'</span>'; }catch(_){ metaText = e.meta ? ' <span class="muted">'+esc(e.meta)+'</span>' : ''; }
          const comp = String(e.component||'').replace(/^whatsapp\\./,'');
          return \`<li><span class="badge-p">\${esc(e.level)}</span> <span class="muted">\${esc(comp)}</span> \${esc(e.message)}\${metaText}</li>\`;
        }).join('');
      } else if(el) el.innerHTML = '<li class="muted">Sin errores recientes</li>';

      // QR: solo se muestra mientras WhatsApp no está conectado.
      try{
        const container = document.getElementById('qr-container');
        if(d.whatsapp.connected){
          container.innerHTML = '<p class="muted">WhatsApp conectado. No se requiere QR.</p>';
        } else {
          const qrRes = await fetch('/api/qr');
          if(qrRes.ok){
            const qrData = await qrRes.json();
            const qrUrl = qrData.qr && typeof qrData.qr.dataUrl === 'string' ? qrData.qr.dataUrl : '';
            if(/^data:image\\/png;base64,[A-Za-z0-9+/=]+$/.test(qrUrl)){
              container.innerHTML = '<img src="'+esc(qrUrl)+'" style="max-width:300px;border:2px solid #333;border-radius:8px;" alt="QR WhatsApp"><p class="muted" style="margin-top:8px;">Escanea con WhatsApp Web</p>';
            } else {
              container.innerHTML = '<p class="muted">Generando QR...</p>';
            }
          }
        }
      }catch(_){}

      // Direcciones MAC SuperFlex por empresa
      try{
        const macRes = await fetch('/api/superflex/macs');
        if(macRes.ok){
          const md = await macRes.json();
          const note = document.getElementById('sf-macs-note');
          if(note){
            note.innerHTML = md.macsDistinct
              ? '<span class="status ok">MACs independientes verificadas</span>'
              : '<span class="status warn">Pendiente verificar MACs distintas en ambos entornos</span>';
          }
          const tb = document.querySelector('#tbl-sf-macs tbody');
          if(tb && Array.isArray(md.items)){
            tb.innerHTML = md.items.map(it => \`<tr>
              <td><strong>\${esc(it.company)}</strong></td>
              <td><code>\${esc(it.mac || 'No disponible')}</code></td>
              <td>\${it.trayReachable ? '<span class="status ok">Activo</span>' : '<span class="status bad">Sin conexión</span>'}</td>
              <td>\${it.sessionActive ? '<span class="status ok">Activa</span>' : '<span class="status warn">En espera / Login</span>'}</td>
            </tr>\`).join('');
          }
        }
      }catch(_){}
    }catch(e){ document.getElementById('wa-status').textContent = 'API no disponible: '+e.message; }
  }
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  refresh(); setInterval(refresh, 5000);
  </script>`;
  return layout('Dashboard', body, 'dash', auth);
}

function renderHistory(auth) {
  const body = `
  <h1>Historial de traslados</h1>
  <div class="filters">
    <select id="f-status">
      <option value="">Todos los estados</option>
      <option value="SUCCESS">Exitoso</option>
      <option value="FAILED">Fallido</option>
      <option value="PROCESSING">En proceso</option>
      <option value="PENDING">Pendiente</option>
    </select>
    <input id="f-doc" placeholder="Documento">
    <button class="btn" onclick="load()">Filtrar</button>
  </div>
  <table id="tbl"><thead><tr>
    <th>Fecha</th><th>Origen</th><th>Solicitante</th><th>Documento</th><th>Hacia</th><th>Estado</th><th>Error</th><th></th>
  </tr></thead><tbody><tr><td colspan="8" class="muted">cargando...</td></tr></tbody></table>
  <p class="muted" id="count"></p>

  <script>
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  async function load(){
    const status = document.getElementById('f-status').value;
    const doc = document.getElementById('f-doc').value.trim();
    const qs = new URLSearchParams();
    if(status) qs.set('status',status);
    if(doc) qs.set('document',doc);
    qs.set('limit','100');
    try{
      const r = await fetch('/api/history?'+qs); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      const tb = document.querySelector('#tbl tbody');
      if(!d.items.length){ tb.innerHTML='<tr><td colspan="8" class="muted">Sin registros</td></tr>'; document.getElementById('count').textContent=''; return; }
      tb.innerHTML = d.items.map(x=>{
        const badge = x.status==='SUCCESS'?'badge-o' : x.status==='FAILED'?'badge-f' : x.status==='PROCESSING'?'badge-p':'badge-s';
        const origin = x.origin === 'panel'
          ? 'Panel' + (x.created_by_username ? ' · ' + esc(x.created_by_username) : '')
          : 'WhatsApp';
        return \`<tr>
          <td>\${esc((x.created_at||'').replace('T',' '))}</td>
          <td>\${origin}</td>
          <td>\${esc(x.caller_label||'-')}</td>
          <td>\${esc(x.document||'-')}</td>
          <td>\${esc(x.destination_branch||'-')}</td>
          <td><span class="\${badge}">\${esc(x.status)}</span></td>
          <td class="muted">\${esc((x.error_message||'').slice(0,40))}</td>
          <td><a href="/history/\${x.id}">ver</a></td>
        </tr>\`;
      }).join('');
      document.getElementById('count').textContent = d.total + ' registro(s)';
    }catch(e){ document.querySelector('#tbl tbody').innerHTML='<tr><td colspan="8">Error: '+esc(e.message)+'</td></tr>'; }
  }
  load(); setInterval(load, 8000);
  </script>`;
  return layout('Historial', body, 'hist', auth);
}

function renderDetail(id, auth) {
  const safeId = Number.parseInt(id, 10);
  const body = `
  <h1>Detalle de operación #${esc(Number.isFinite(safeId) ? safeId : id)}</h1>
  <div class="section" id="detail"><p class="muted">cargando...</p></div>
  <div class="section"><h2>Logs</h2><div id="logs"><p class="muted">cargando...</p></div></div>
  <p><a href="/history">← Volver</a></p>
  <script>
  const HISTORY_ID = ${JSON.stringify(Number.isFinite(safeId) ? safeId : String(id || '')).replace(/[<>&\/]/g, (c) => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '/': '\\u002f' }[c]))};
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  (async()=>{
    try{
      const r = await fetch('/api/history/' + encodeURIComponent(HISTORY_ID)); if(!r.ok) throw new Error(r.status);
      const d = await r.json(); const t = d.transfer;
      document.getElementById('detail').innerHTML = \`
        <table><tr><td>ID</td><td>\${t.id}</td></tr>
        <tr><td>Message ID</td><td>\${esc(t.message_id)}</td></tr>
        <tr><td>Origen</td><td>\${esc(t.origin||'whatsapp')}\${t.created_by_username?' · '+esc(t.created_by_username):''}</td></tr>
        <tr><td>Teléfono</td><td>\${esc(t.phone_number)}</td></tr>
        <tr><td>Documento</td><td>\${esc(t.document)}</td></tr>
        <tr><td>Sucursal anterior</td><td>\${esc(t.source_branch||'-')}</td></tr>
        <tr><td>Sucursal nueva</td><td>\${esc(t.destination_branch)}</td></tr>
        <tr><td>Estado</td><td><span class="badge-\${t.status==='SUCCESS'?'o':t.status==='FAILED'?'f':'p'}">\${esc(t.status)}</span></td></tr>
        <tr><td>Error</td><td>\${esc(t.error_message||'-')}</td></tr>
        <tr><td>Iniciado</td><td>\${esc(t.started_at||'-')}</td></tr>
        <tr><td>Completado</td><td>\${esc(t.completed_at||'-')}</td></tr>
        <tr><td>Creado</td><td>\${esc(t.created_at)}</td></tr>
      </table>\`;
      const logs = d.logs||[];
      document.getElementById('logs').innerHTML = logs.length
        ? '<pre style="white-space:pre-wrap;font-size:12px">'+logs.map(l=>\`[\${esc(l.created_at)}] \${esc((l.level||'').toUpperCase())} \${esc(l.component||'')} \${esc(l.message)}\${l.meta?' '+esc(l.meta):''}\`).join('\\n')+'</pre>'
        : '<p class="muted">Sin logs</p>';
    }catch(e){ document.getElementById('detail').innerHTML='Error: '+esc(e.message); }
  })();
  </script>`;
  return layout('Detalle', body, 'hist', auth);
}

function renderNumbers(auth) {
  const body = `
  <h1>Números autorizados</h1>
  <p class="muted">Solo los números registrados aquí pueden solicitar traslados por WhatsApp. Se comparan los últimos 10 dígitos del número de WhatsApp contra la clave normalizada guardada.</p>
  <div class="section">
    <div id="n-msg" class="msg"></div>
    <div class="filters">
      <input id="n-phone" placeholder="Número (solo dígitos, con indicativo)" oninput="updatePreview()">
      <input id="n-label" placeholder="Etiqueta (opcional, ej: Juan Pérez)">
      <button class="btn" onclick="addNumber()">Agregar</button>
    </div>
    <p id="n-preview" style="color:#60a5fa;font-size:0.9em;margin:4px 0 0"></p>
    <table id="tbl-numbers"><thead><tr><th>Número</th><th>Etiqueta</th><th>Agregado</th><th></th></tr></thead>
    <tbody><tr><td colspan="4" class="muted">cargando...</td></tr></tbody></table>
  </div>

  <div class="section inline-edit" id="n-edit-box">
    <h2>Editar número autorizado <span id="ne-ref" class="muted"></span></h2>
    <div class="form-grid">
      <div><label>Número (solo dígitos, con indicativo)</label><input id="ne-phone" placeholder="Número" oninput="updateEditPreview()"></div>
      <div><label>Etiqueta (opcional)</label><input id="ne-label" placeholder="Ej: Juan Pérez"></div>
      <div class="row-actions">
        <button class="btn" onclick="saveEdit()">Guardar cambios</button>
        <button class="btn secondary" onclick="closeEdit()">Cancelar</button>
      </div>
    </div>
    <p id="ne-preview" style="color:#60a5fa;font-size:0.9em;margin:8px 0 0"></p>
  </div>

  <script>
  let NUMBERS = [];
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function msg(text, ok){
    const el = document.getElementById('n-msg');
    el.className = 'msg ' + (ok ? 'ok' : 'err');
    el.textContent = text;
    setTimeout(()=>{ el.className='msg'; el.textContent=''; }, 5000);
  }
  function normalizePreview(phone){
    const digits = String(phone||'').replace(/[^0-9]/g,'');
    return digits.length > 10 ? digits.slice(-10) : digits;
  }
  async function loadNumbers(){
    try{
      const r = await fetch('/api/allowed-numbers'); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      NUMBERS = d.items || [];
      const tb = document.querySelector('#tbl-numbers tbody');
      if(!NUMBERS.length){ tb.innerHTML = '<tr><td colspan="4" class="muted">Sin números registrados (ningún número está autorizado)</td></tr>'; return; }
      tb.innerHTML = NUMBERS.map(n => \`<tr>
        <td>\${esc(n.phone_number)}</td>
        <td>\${esc(n.label||'-')}</td>
        <td>\${esc((n.created_at||'').replace('T',' '))}</td>
        <td><div class="row-actions">
          <button class="btn small" data-action="edit" data-phone="\${esc(n.phone_number)}">Editar</button>
          <button class="btn danger small" data-action="remove" data-phone="\${esc(n.phone_number)}">Eliminar</button>
        </div></td>
      </tr>\`).join('');
    }catch(e){ document.querySelector('#tbl-numbers tbody').innerHTML = '<tr><td colspan="4">Error: '+esc(e.message)+'</td></tr>'; }
  }
  function updatePreview(){
    const phone = document.getElementById('n-phone').value.trim();
    const el = document.getElementById('n-preview');
    if(!phone){ el.textContent=''; return; }
    el.textContent = 'Se guardará como: ' + normalizePreview(phone);
  }
  function updateEditPreview(){
    const phone = document.getElementById('ne-phone').value.trim();
    const el = document.getElementById('ne-preview');
    if(!phone){ el.textContent=''; return; }
    el.textContent = 'Se guardará como: ' + normalizePreview(phone);
  }
  function openEdit(phone){
    const item = NUMBERS.find(x => x.phone_number === phone);
    if(!item) return;
    window.__editPhone = phone;
    document.getElementById('ne-ref').textContent = phone;
    document.getElementById('ne-phone').value = item.phone_number || '';
    document.getElementById('ne-label').value = item.label || '';
    updateEditPreview();
    document.getElementById('n-edit-box').style.display = 'block';
    document.getElementById('n-edit-box').scrollIntoView({ behavior:'smooth' });
  }
  function closeEdit(){
    window.__editPhone = null;
    document.getElementById('ne-preview').textContent = '';
    document.getElementById('n-edit-box').style.display = 'none';
  }
  async function saveEdit(){
    const originalPhone = window.__editPhone;
    if(!originalPhone) return;
    const phone = document.getElementById('ne-phone').value.trim();
    const label = document.getElementById('ne-label').value.trim();
    if(!phone){
      msg('Ingrese un número válido', false);
      return;
    }
    const r = await fetch('/api/allowed-numbers/' + encodeURIComponent(originalPhone), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: phone, label }),
    });
    const d = await r.json().catch(()=>({}));
    if(r.ok){
      msg('Número actualizado correctamente', true);
      closeEdit();
      loadNumbers();
    } else {
      msg(d.error || 'No se pudo actualizar el número', false);
    }
  }
  async function addNumber(){
    const phone = document.getElementById('n-phone').value.trim();
    const label = document.getElementById('n-label').value.trim();
    if(!phone) return;
    const r = await fetch('/api/allowed-numbers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_number: phone, label }),
    });
    if(r.ok){
      document.getElementById('n-phone').value = '';
      document.getElementById('n-label').value = '';
      document.getElementById('n-preview').textContent = '';
      msg('Número agregado correctamente', true);
      loadNumbers();
    } else {
      const d = await r.json().catch(()=>({}));
      msg(d.error || 'No se pudo agregar el número', false);
    }
  }
  async function removeNumber(phone){
    if(!confirm('¿Eliminar el número '+phone+'?')) return;
    await fetch('/api/allowed-numbers/'+encodeURIComponent(phone), { method: 'DELETE' });
    if(window.__editPhone === phone) closeEdit();
    loadNumbers();
  }
  document.querySelector('#tbl-numbers tbody').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action][data-phone]');
    if (!btn) return;
    const phone = btn.getAttribute('data-phone');
    if (btn.getAttribute('data-action') === 'edit') openEdit(phone);
    else if (btn.getAttribute('data-action') === 'remove') removeNumber(phone);
  });
  loadNumbers();
  </script>`;
  return layout('Números autorizados', body, 'numbers', auth);
}

function renderUsers(auth) {
  const body = `
  <h1>Usuarios</h1>
  <p class="muted">El administrador principal (${esc(config.admin.user)}) se define en el archivo .env y no se puede deshabilitar desde aquí. Los usuarios creados aquí pueden tener rol Programador, Cartera o Administrador.</p>
  <div class="section">
    <h2>Crear usuario</h2>
    <div id="u-msg" class="msg"></div>
    <div class="form-grid">
      <div><label>Usuario</label><input id="u-username" placeholder="ej: juan.perez" autocomplete="off"></div>
      <div><label>Nombre para mostrar</label><input id="u-display" placeholder="Juan Pérez" autocomplete="off"></div>
      <div><label>Rol</label>
        <select id="u-role">
          <option value="scheduler">Usuario programador</option>
          <option value="cartera">Usuario de Cartera</option>
          <option value="admin">Administrador</option>
        </select>
      </div>
      <div><label>Contraseña (mín. 8)</label><input id="u-password" type="password" autocomplete="new-password"></div>
      <div><button class="btn" onclick="createUser()">Crear usuario</button></div>
    </div>
  </div>

  <table id="tbl-users"><thead><tr>
    <th>Usuario</th><th>Nombre</th><th>Rol</th><th>Estado</th><th>Creado</th><th>Acciones</th>
  </tr></thead><tbody><tr><td colspan="6" class="muted">cargando...</td></tr></tbody></table>

  <div class="section inline-edit" id="u-edit-box">
    <h2>Editar usuario <span id="ue-ref" class="muted"></span></h2>
    <div class="form-grid">
      <input type="hidden" id="ue-id">
      <div><label>Nombre para mostrar</label><input id="ue-display" autocomplete="off"></div>
      <div><label>Rol</label>
        <select id="ue-role">
          <option value="scheduler">Usuario programador</option>
          <option value="cartera">Usuario de Cartera</option>
          <option value="admin">Administrador</option>
        </select>
      </div>
      <div><label>Nueva contraseña (opcional, mín. 8)</label><input id="ue-password" type="password" autocomplete="new-password"></div>
      <div class="row-actions">
        <button class="btn" onclick="saveUserEdit()">Guardar cambios</button>
        <button class="btn secondary" onclick="closeUserEdit()">Cancelar</button>
      </div>
    </div>
  </div>

  <script>
  let _usersById = {};
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function msg(text, ok){
    const el = document.getElementById('u-msg');
    el.className = 'msg ' + (ok ? 'ok' : 'err');
    el.textContent = text;
    setTimeout(()=>{ el.className='msg'; el.textContent=''; }, 4000);
  }
  function roleBadge(r){
    if(r==='admin') return '<span class="badge-o">admin</span>';
    if(r==='cartera') return '<span class="badge-p">cartera</span>';
    return '<span class="badge-s">'+esc(r)+'</span>';
  }
  async function loadUsers(){
    try{
      const r = await fetch('/api/users'); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      _usersById = {};
      const tb = document.querySelector('#tbl-users tbody');
      const rows = [];
      rows.push(\`<tr>
        <td><strong>\${esc(d.primaryAdmin.username)}</strong></td>
        <td>Administrador principal</td>
        <td><span class="badge-o">admin</span></td>
        <td><span class="status ok">Habilitado</span></td>
        <td>—</td>
        <td class="muted">Definido en .env</td>
      </tr>\`);
      for(const u of d.items){
        _usersById[u.id] = u;
        rows.push(\`<tr>
          <td>\${esc(u.username)}</td>
          <td>\${esc(u.display_name||'-')}</td>
          <td>\${roleBadge(u.role)}</td>
          <td>\${u.enabled ? '<span class="status ok">Habilitado</span>' : '<span class="status bad">Deshabilitado</span>'}</td>
          <td>\${esc((u.created_at||'').replace('T',' '))}</td>
          <td><div class="row-actions">
            <button class="btn secondary small" onclick="openUserEdit(\${u.id})">Editar</button>
            <button class="btn secondary small" onclick="toggleUser(\${u.id}, \${u.enabled?0:1})">\${u.enabled?'Deshabilitar':'Habilitar'}</button>
            <button class="btn secondary small" onclick="resetPassword(\${u.id})">Cambiar contraseña</button>
          </div></td>
        </tr>\`);
      }
      tb.innerHTML = rows.join('');
    }catch(e){ document.querySelector('#tbl-users tbody').innerHTML = '<tr><td colspan="6">Error: '+esc(e.message)+'</td></tr>'; }
  }
  function openUserEdit(id){
    const u = _usersById[id];
    if(!u) return;
    document.getElementById('ue-id').value = String(u.id);
    document.getElementById('ue-ref').textContent = u.username;
    document.getElementById('ue-display').value = u.display_name || '';
    document.getElementById('ue-role').value = u.role || 'scheduler';
    document.getElementById('ue-password').value = '';
    document.getElementById('u-edit-box').style.display = 'block';
    document.getElementById('u-edit-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function closeUserEdit(){
    document.getElementById('u-edit-box').style.display = 'none';
  }
  async function saveUserEdit(){
    const id = document.getElementById('ue-id').value;
    const payload = {
      display_name: document.getElementById('ue-display').value.trim(),
      role: document.getElementById('ue-role').value,
    };
    const pwd = document.getElementById('ue-password').value;
    if(pwd) payload.password = pwd;
    const r = await fetch('/api/users/'+id, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    const d = await r.json().catch(()=>({}));
    if(r.ok){
      closeUserEdit();
      msg('Usuario actualizado correctamente', true);
      loadUsers();
    } else { msg(d.error || 'No se pudo actualizar el usuario', false); }
  }
  async function createUser(){
    const payload = {
      username: document.getElementById('u-username').value.trim(),
      display_name: document.getElementById('u-display').value.trim(),
      role: document.getElementById('u-role').value,
      password: document.getElementById('u-password').value,
    };
    const r = await fetch('/api/users', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    const d = await r.json().catch(()=>({}));
    if(r.ok){
      document.getElementById('u-username').value='';
      document.getElementById('u-display').value='';
      document.getElementById('u-password').value='';
      msg('Usuario creado correctamente', true);
      loadUsers();
    } else { msg(d.error || 'No se pudo crear el usuario', false); }
  }
  async function toggleUser(id, enabled){
    const r = await fetch('/api/users/'+id, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ enabled: !!enabled }) });
    const d = await r.json().catch(()=>({}));
    if(r.ok){ msg(enabled?'Usuario habilitado':'Usuario deshabilitado', true); loadUsers(); }
    else { msg(d.error || 'No se pudo actualizar', false); }
  }
  async function resetPassword(id){
    const pwd = prompt('Nueva contraseña (mínimo 8 caracteres):');
    if(pwd === null) return;
    const r = await fetch('/api/users/'+id, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ password: pwd }) });
    const d = await r.json().catch(()=>({}));
    if(r.ok){ msg('Contraseña actualizada', true); }
    else { msg(d.error || 'No se pudo actualizar la contraseña', false); }
  }
  loadUsers();
  </script>`;
  return layout('Usuarios', body, 'users', auth);
}

function renderSchedules(auth) {
  const isAdmin = auth && auth.role === 'admin';
  const body = `
  <h1>${isAdmin ? 'Programaciones' : 'Mis programaciones'}</h1>
  <p class="muted">Los traslados programados se ejecutan automáticamente a la fecha y hora indicadas (zona horaria America/Bogota). Estados: SCHEDULED (programado), QUEUED (en cola), PROCESSING (ejecutando), SUCCESS, FAILED, CANCELLED.</p>
  <div class="filters">
    <a class="btn" href="/schedules/new">+ Nueva programación</a>
    <select id="f-status">
      <option value="">Todos los estados</option>
      <option value="SCHEDULED">Programado</option>
      <option value="QUEUED">En cola</option>
      <option value="PROCESSING">Ejecutando</option>
      <option value="SUCCESS">Exitoso</option>
      <option value="FAILED">Fallido</option>
      <option value="CANCELLED">Cancelado</option>
    </select>
    <input id="f-date" type="date" title="Fecha programada">
    <input id="f-doc" placeholder="Documento">
    <button class="btn secondary" onclick="load()">Filtrar</button>
  </div>
  <div id="s-msg" class="msg"></div>
  <table id="tbl-sched"><thead><tr>
    <th>Programado</th><th>Documento</th><th>Sucursal</th><th>Estado</th>
    ${isAdmin ? '<th>Creado por</th>' : ''}
    <th>Retraso</th><th>Resultado</th><th>Acciones</th>
  </tr></thead><tbody><tr><td colspan="${isAdmin ? 8 : 7}" class="muted">cargando...</td></tr></tbody></table>

  <div class="section inline-edit" id="edit-box">
    <h2>Editar programación <span id="e-ref" class="muted"></span></h2>
    <div class="form-grid">
      <div><label>Documento</label><input id="e-document"></div>
      <div><label>Sucursal destino</label><input id="e-branch"></div>
      <div><label>Fecha (Bogotá)</label><input id="e-date" type="text" placeholder="AAAA-MM-DD"></div>
      <div><label>Hora (Bogotá)</label><input id="e-time" type="text" placeholder="HH:MM"></div>
      <div class="row-actions">
        <button class="btn" onclick="saveEdit()">Guardar cambios</button>
        <button class="btn secondary" onclick="closeEdit()">Cancelar</button>
      </div>
    </div>
  </div>

  <script>
  let ROWS = [];
  const LABELS = { SCHEDULED:'Programado', QUEUED:'En cola', PROCESSING:'En proceso', SUCCESS:'Exitoso', FAILED:'Fallido', CANCELLED:'Cancelado' };
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function msg(text, ok){
    const el = document.getElementById('s-msg');
    el.className = 'msg ' + (ok ? 'ok' : 'err');
    el.textContent = text;
    setTimeout(()=>{ el.className='msg'; el.textContent=''; }, 5000);
  }
  function bogotaNow(){
    const s = new Date().toLocaleString('sv-SE', { timeZone:'America/Bogota' });
    const parts = s.split(' ');
    return { date: parts[0], time: (parts[1]||'').slice(0,5) };
  }
  function syncEditMin(){
    const now = bogotaNow();
    const dateEl = document.getElementById('e-date');
    const timeEl = document.getElementById('e-time');
    dateEl.dataset.minDate = now.date;
    if(dateEl.value === now.date){
      timeEl.dataset.minTime = now.time;
      if(timeEl.value && timeEl.value < now.time) timeEl.value = '';
    } else {
      delete timeEl.dataset.minTime;
    }
  }
  TransferPicker.date(document.getElementById('e-date'));
  TransferPicker.time(document.getElementById('e-time'));
  document.getElementById('e-date').addEventListener('change', syncEditMin);
  syncEditMin();
  async function load(){
    const qs = new URLSearchParams();
    const status = document.getElementById('f-status').value;
    const date = document.getElementById('f-date').value;
    const doc = document.getElementById('f-doc').value.trim();
    if(status) qs.set('status', status);
    if(date) qs.set('date', date);
    if(doc) qs.set('document', doc);
    qs.set('limit','200');
    try{
      const r = await fetch('/api/schedules?'+qs); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      ROWS = d.items;
      const cols = ${isAdmin ? 8 : 7};
      const tb = document.querySelector('#tbl-sched tbody');
      if(!d.items.length){ tb.innerHTML = '<tr><td colspan="'+cols+'" class="muted">Sin programaciones</td></tr>'; return; }
      tb.innerHTML = d.items.map(s=>{
        const when = esc(s.scheduled_date) + ' ' + esc(s.scheduled_time);
        const result = s.status==='FAILED' ? esc(s.error_message||'Fallido')
          : s.status==='SUCCESS' ? esc(s.result_message||'Ejecutado')
          : s.status==='CANCELLED' ? esc('Cancelado'+(s.cancelled_by?' por '+s.cancelled_by:''))
          : '—';
        const actions = s.status==='SCHEDULED'
          ? '<div class="row-actions"><button class="btn small" onclick="openEdit('+s.id+')">Editar</button>'+
            '<button class="btn danger small" onclick="cancelSchedule('+s.id+')">Cancelar</button></div>'
          : '<span class="muted">—</span>';
        return '<tr>'+
          '<td>'+when+'</td>'+
          '<td>'+esc(s.document)+'</td>'+
          '<td>'+esc(s.destination_branch)+'</td>'+
          '<td><span class="st st-'+esc(s.status)+'">'+esc(LABELS[s.status]||s.status)+'</span></td>'+
          ${isAdmin ? "'<td>'+esc(s.created_by_username||'-')+'</td>'+" : "''+"}
          '<td>'+(s.late ? '<span class="status warn">Retrasada</span>' : '<span class="muted">—</span>')+'</td>'+
          '<td class="muted">'+result+'</td>'+
          '<td>'+actions+'</td>'+
        '</tr>';
      }).join('');
    }catch(e){ document.querySelector('#tbl-sched tbody').innerHTML = '<tr><td colspan="8">Error: '+esc(e.message)+'</td></tr>'; }
  }
  function openEdit(id){
    const s = ROWS.find(x=>x.id===id); if(!s) return;
    window.__editId = id;
    document.getElementById('e-ref').textContent = '#'+id;
    document.getElementById('e-document').value = s.document;
    document.getElementById('e-branch').value = s.destination_branch;
    document.getElementById('e-date').value = s.scheduled_date;
    document.getElementById('e-time').value = s.scheduled_time;
    syncEditMin();
    document.getElementById('edit-box').style.display = 'block';
    document.getElementById('edit-box').scrollIntoView({behavior:'smooth'});
  }
  function closeEdit(){
    window.__editId = null;
    document.getElementById('edit-box').style.display = 'none';
  }
  async function saveEdit(){
    const id = window.__editId; if(!id) return;
    const payload = {
      document: document.getElementById('e-document').value.trim(),
      destination_branch: document.getElementById('e-branch').value.trim(),
      scheduled_date: document.getElementById('e-date').value,
      scheduled_time: document.getElementById('e-time').value,
    };
    const r = await fetch('/api/schedules/'+id, { method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    const d = await r.json().catch(()=>({}));
    if(r.ok){ msg('Programación actualizada', true); closeEdit(); load(); }
    else { msg(d.error || 'No se pudo actualizar', false); }
  }
  async function cancelSchedule(id){
    if(!confirm('¿Cancelar esta programación?')) return;
    const r = await fetch('/api/schedules/'+id+'/cancel', { method:'POST' });
    const d = await r.json().catch(()=>({}));
    if(r.ok){ msg('Programación cancelada', true); load(); }
    else { msg(d.error || 'No se pudo cancelar', false); }
  }
  load(); setInterval(load, 15000);
  </script>`;
  return layout('Programaciones', body, 'sched', auth);
}

function renderScheduleNew(auth) {
  const body = `
  <h1>Programar traslado</h1>
  <p class="muted">El traslado se ejecutará automáticamente en la fecha y hora indicadas, en zona horaria America/Bogota (hora de Colombia).</p>
  <div class="section">
    <div id="n-msg" class="msg"></div>
    <div class="form-grid">
      <div><label>Documento del empleado</label><input id="p-document" inputmode="numeric" placeholder="Ej: 1234567890" autocomplete="off"></div>
      <div><label>Sucursal destino (código)</label><input id="p-branch" placeholder="Ej: 1" autocomplete="off"></div>
      <div><label>Fecha (Bogotá)</label><input id="p-date" type="text" placeholder="AAAA-MM-DD"></div>
      <div><label>Hora (Bogotá)</label><input id="p-time" type="text" placeholder="HH:MM"></div>
      <div class="row-actions">
        <button class="btn" onclick="submitSchedule()">Programar</button>
        <a class="btn secondary" href="/schedules" style="text-decoration:none">Ver programaciones</a>
      </div>
    </div>
    <p class="muted" id="p-hint" style="margin-top:12px"></p>
  </div>
  <script>
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function bogotaNow(){
    const s = new Date().toLocaleString('sv-SE', { timeZone:'America/Bogota' });
    const parts = s.split(' ');
    return { date: parts[0], time: (parts[1]||'').slice(0,5) };
  }
  function msg(text, ok){
    const el = document.getElementById('n-msg');
    el.className = 'msg ' + (ok ? 'ok' : 'err');
    el.textContent = text;
  }
  function syncHint(){
    const now = bogotaNow();
    const dateEl = document.getElementById('p-date');
    const timeEl = document.getElementById('p-time');
    dateEl.dataset.minDate = now.date;
    if(dateEl.value === now.date){
      timeEl.dataset.minTime = now.time;
      if(timeEl.value && timeEl.value < now.time) timeEl.value = '';
    } else {
      delete timeEl.dataset.minTime;
    }
    document.getElementById('p-hint').textContent = 'Hora actual en Bogotá: ' + now.date + ' ' + now.time;
  }
  TransferPicker.date(document.getElementById('p-date'));
  TransferPicker.time(document.getElementById('p-time'));
  document.getElementById('p-date').addEventListener('change', syncHint);
  syncHint(); setInterval(syncHint, 30000);
  async function submitSchedule(){
    const payload = {
      document: document.getElementById('p-document').value.trim(),
      destination_branch: document.getElementById('p-branch').value.trim(),
      scheduled_date: document.getElementById('p-date').value,
      scheduled_time: document.getElementById('p-time').value,
    };
    if(!payload.document || !payload.destination_branch || !payload.scheduled_date || !payload.scheduled_time){
      msg('Complete todos los campos.', false); return;
    }
    const r = await fetch('/api/schedules', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    const d = await r.json().catch(()=>({}));
    if(r.ok){
      msg('Programación creada. Redirigiendo...', true);
      setTimeout(()=>{ window.location.href = '/schedules'; }, 900);
    } else { msg(d.error || 'No se pudo programar el traslado', false); }
  }
  </script>`;
  return layout('Programar traslado', body, 'schednew', auth);
}

function renderLogin(error) {
  const errorMsg = error
    ? `<div class="login-err">${esc(error)}</div>`
    : '';
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Iniciar sesión · Bot Operativo</title>
<style>
  :root { --bg:#070b14; --card:rgba(17,27,46,0.88); --line:rgba(148,163,184,0.18); --txt:#f1f5f9; --muted:#94a3b8; --blue:#3b82f6; }
  * { box-sizing:border-box }
  body {
    margin:0;
    min-height:100vh;
    padding:20px;
    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Inter,sans-serif;
    color:var(--txt);
    display:flex;
    align-items:center;
    justify-content:center;
    background:
      radial-gradient(640px 420px at 18% 15%, rgba(37,99,235,0.22), transparent 60%),
      radial-gradient(600px 400px at 82% 85%, rgba(99,102,241,0.18), transparent 60%),
      var(--bg);
    -webkit-font-smoothing:antialiased;
  }
  .login-box {
    width:100%;
    max-width:410px;
    background:var(--card);
    border:1px solid var(--line);
    border-radius:20px;
    padding:38px 34px 32px;
    backdrop-filter:blur(16px);
    box-shadow:0 24px 64px rgba(2,6,23,0.65), inset 0 1px 0 rgba(255,255,255,0.06);
  }
  .login-brand {
    display:flex;
    flex-direction:column;
    align-items:center;
    margin-bottom:26px;
    text-align:center;
  }
  .login-logo {
    width:56px; height:56px; border-radius:16px;
    display:flex; align-items:center; justify-content:center;
    background:linear-gradient(135deg,#2563eb 0%,#4f46e5 100%);
    color:#fff;
    margin-bottom:14px;
    box-shadow:0 14px 30px rgba(37,99,235,0.42), inset 0 1px 0 rgba(255,255,255,0.3);
  }
  .login-logo svg { width:28px; height:28px }
  h1 { margin:0 0 6px; font-size:24px; font-weight:800; letter-spacing:-0.02em; color:#fff }
  .subtitle { margin:0; color:var(--muted); font-size:13.5px; font-weight:500 }
  .login-err {
    background:rgba(239,68,68,.14);
    border:1px solid rgba(239,68,68,.32);
    color:#fca5a5;
    padding:11px 14px;
    border-radius:10px;
    margin-bottom:18px;
    font-size:13.5px;
    font-weight:600;
  }
  label {
    display:block;
    font-size:11.5px;
    font-weight:700;
    color:var(--muted);
    margin-bottom:6px;
    text-transform:uppercase;
    letter-spacing:0.05em;
  }
  input[type="text"], input[type="password"] {
    width:100%;
    padding:11px 14px;
    background:#09101d;
    color:var(--txt);
    border:1px solid rgba(148,163,184,0.22);
    border-radius:10px;
    font-size:14.5px;
    font-family:inherit;
    margin-bottom:18px;
    transition:border-color .15s ease, box-shadow .15s ease, background .15s ease;
  }
  input:focus {
    outline:none;
    border-color:var(--blue);
    box-shadow:0 0 0 3px rgba(59,130,246,0.24);
    background:#0c1526;
  }
  button {
    width:100%;
    padding:12px 16px;
    background:linear-gradient(135deg,#2563eb 0%,#4f46e5 100%);
    color:#fff;
    border:1px solid rgba(96,165,250,0.3);
    border-radius:10px;
    font-size:15px;
    font-weight:700;
    font-family:inherit;
    cursor:pointer;
    margin-top:4px;
    box-shadow:0 10px 24px rgba(37,99,235,0.35);
    transition:transform .12s ease, filter .15s ease, box-shadow .15s ease;
  }
  button:hover { filter:brightness(1.08); transform:translateY(-1px); box-shadow:0 14px 28px rgba(37,99,235,0.45) }
  button:active { transform:translateY(0) }
  .login-foot {
    margin-top:22px;
    padding-top:16px;
    border-top:1px solid rgba(148,163,184,0.12);
    text-align:center;
    font-size:12px;
    color:#64748b;
  }
</style>
</head>
<body>
<div class="login-box">
  <div class="login-brand">
    <div class="login-logo">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5z"/><path d="M12 22V12"/><path d="m3 7 9 5 9-5"/></svg>
    </div>
    <h1>Bot Operativo</h1>
    <p class="subtitle">Panel Operativo · SERVIRED &amp; MULTIRED</p>
  </div>
  ${errorMsg}
  <form method="POST" action="/login">
    <label>Usuario</label>
    <input type="text" name="username" autocomplete="username" placeholder="Ingresa tu usuario" required autofocus>
    <label>Contraseña</label>
    <input type="password" name="password" autocomplete="current-password" placeholder="••••••••" required>
    <button type="submit">Iniciar sesión</button>
  </form>
  <div class="login-foot">Acceso exclusivo para personal autorizado</div>
</div>
</body>
</html>`;
}

function renderSuperflex(auth) {
  const body = `
  <h1>SuperFlex · Direcciones MAC y Papelería</h1>
  <p class="muted">Consulta las direcciones MAC reales reportadas por <code>superflex-tray-icon.jar</code> en cada contenedor independiente y el historial de asignaciones de papelería.</p>

  <div class="section">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px">
      <h2 style="margin:0">Direcciones MAC configuradas por empresa</h2>
      <div style="display:flex;gap:10px;align-items:center">
        <span id="mac-distinct-badge" class="muted">Verificando...</span>
        <button class="btn secondary small" onclick="loadMacs()">Actualizar MACs</button>
      </div>
    </div>
    <table id="tbl-macs"><thead><tr>
      <th>Empresa</th><th>Dirección MAC</th><th>Usuario</th><th>TrayIcon (9494)</th><th>Sesión SuperFlex</th><th>Detalle</th>
    </tr></thead><tbody><tr><td colspan="6" class="muted">cargando...</td></tr></tbody></table>
  </div>

  <div class="section">
    <h2>Historial de asignaciones de papelería</h2>
    <div class="filters">
      <select id="p-company">
        <option value="">Todas las empresas</option>
        <option value="SERVIRED">SERVIRED</option>
        <option value="MULTIRED">MULTIRED</option>
      </select>
      <select id="p-status">
        <option value="">Todos los estados</option>
        <option value="SUCCESS">Exitoso</option>
        <option value="FAILED">Fallido</option>
        <option value="PROCESSING">En proceso</option>
        <option value="PENDING">Pendiente</option>
      </select>
      <input id="p-doc" placeholder="Documento">
      <button class="btn" onclick="loadHistory()">Filtrar</button>
    </div>
    <table id="tbl-pap"><thead><tr>
      <th>Fecha</th><th>Empresa</th><th>Solicitante</th><th>Documento</th><th>Unidad / Cant.</th><th>MAC</th><th>Estado</th><th>Detalle / Error</th>
    </tr></thead><tbody><tr><td colspan="8" class="muted">cargando...</td></tr></tbody></table>
    <p class="muted" id="p-count"></p>
  </div>

  <div class="section">
    <h2>Historial de cambios Recursos POS (Módem / Radio / Operadores)</h2>
    <div class="filters">
      <select id="pr-company">
        <option value="">Todas las empresas</option>
        <option value="SERVIRED">SERVIRED</option>
        <option value="MULTIRED">MULTIRED</option>
      </select>
      <select id="pr-op">
        <option value="">Todas las operaciones</option>
        <option value="MODEM">Módem</option>
        <option value="RADIO">Radio</option>
        <option value="CLARO">Claro</option>
        <option value="MOVISTAR">Movistar</option>
        <option value="TIGO">Tigo</option>
      </select>
      <select id="pr-status">
        <option value="">Todos los estados</option>
        <option value="SUCCESS">Exitoso</option>
        <option value="FAILED">Fallido</option>
        <option value="PROCESSING">En proceso</option>
        <option value="PENDING">Pendiente</option>
      </select>
      <input id="pr-pos" placeholder="Id Punto de Venta">
      <button class="btn" onclick="loadPosResources()">Filtrar</button>
    </div>
    <table id="tbl-pos-res"><thead><tr>
      <th>Fecha</th><th>Empresa</th><th>Solicitante</th><th>Id PDV</th><th>Operación</th><th>Cambio realizado</th><th>Estado</th><th>Detalle / Error</th>
    </tr></thead><tbody><tr><td colspan="8" class="muted">cargando...</td></tr></tbody></table>
    <p class="muted" id="pr-count"></p>
  </div>

  <script>
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  async function loadMacs(){
    try{
      const r = await fetch('/api/superflex/macs'); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      const badge = document.getElementById('mac-distinct-badge');
      badge.innerHTML = d.macsDistinct
        ? '<span class="status ok">MACs diferentes y activas</span>'
        : '<span class="status warn">MACs no verificadas o iguales</span>';
      const tb = document.querySelector('#tbl-macs tbody');
      tb.innerHTML = (d.items || []).map(it => \`<tr>
        <td><strong>\${esc(it.company)}</strong></td>
        <td><code>\${esc(it.mac || 'No disponible')}</code></td>
        <td>\${esc(it.user || '-')}</td>
        <td>\${it.trayReachable ? '<span class="status ok">Activo</span>' : '<span class="status bad">Desconectado</span>'}</td>
        <td>\${it.sessionActive ? '<span class="status ok">Activa</span>' : '<span class="status warn">En espera / Login</span>'}</td>
        <td class="muted">\${esc(it.error || 'OK')}</td>
      </tr>\`).join('');
    }catch(e){
      document.querySelector('#tbl-macs tbody').innerHTML = '<tr><td colspan="6">Error: '+esc(e.message)+'</td></tr>';
    }
  }
  async function loadHistory(){
    const qs = new URLSearchParams();
    const company = document.getElementById('p-company').value;
    const status = document.getElementById('p-status').value;
    const doc = document.getElementById('p-doc').value.trim();
    if(company) qs.set('company', company);
    if(status) qs.set('status', status);
    if(doc) qs.set('document', doc);
    qs.set('limit', '100');
    try{
      const r = await fetch('/api/papeleria?'+qs); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      const tb = document.querySelector('#tbl-pap tbody');
      if(!d.items.length){
        tb.innerHTML = '<tr><td colspan="8" class="muted">Sin registros</td></tr>';
        document.getElementById('p-count').textContent = '';
        return;
      }
      tb.innerHTML = d.items.map(x => {
        const badge = x.status==='SUCCESS'?'badge-o' : x.status==='FAILED'?'badge-f' : x.status==='PROCESSING'?'badge-p':'badge-s';
        const qty = x.quantity_assigned ? (esc(x.unit_detected || 'ROLLO') + ' -> ' + esc(x.quantity_assigned) + ' ROLLOS') : '-';
        const detail = x.status === 'FAILED' ? (x.error_message || x.error_code || 'Error') : (x.serie_alf ? ('Serie ' + x.serie_alf + ' (' + (x.numero_inicial||'') + '-' + (x.numero_final||'') + ')') : 'OK');
        return \`<tr>
          <td>\${esc((x.created_at||'').replace('T',' '))}</td>
          <td><strong>\${esc(x.company||'-')}</strong></td>
          <td>\${esc(x.caller_label||'-')}</td>
          <td>\${esc(x.document||'-')}</td>
          <td>\${qty}</td>
          <td><code>\${esc(x.worker_mac||'-')}</code></td>
          <td><span class="\${badge}">\${esc(x.status)}</span></td>
          <td class="muted">\${esc(detail)}</td>
        </tr>\`;
      }).join('');
      document.getElementById('p-count').textContent = d.total + ' registro(s)';
    }catch(e){
      document.querySelector('#tbl-pap tbody').innerHTML = '<tr><td colspan="8">Error: '+esc(e.message)+'</td></tr>';
    }
  }
  async function loadPosResources(){
    const qs = new URLSearchParams();
    const company = document.getElementById('pr-company').value;
    const operation = document.getElementById('pr-op').value;
    const status = document.getElementById('pr-status').value;
    const posId = document.getElementById('pr-pos').value.trim();
    if(company) qs.set('company', company);
    if(operation) qs.set('operation', operation);
    if(status) qs.set('status', status);
    if(posId) qs.set('pos_id', posId);
    qs.set('limit', '100');
    try{
      const r = await fetch('/api/pos-resources?'+qs); if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      const tb = document.querySelector('#tbl-pos-res tbody');
      if(!d.items.length){
        tb.innerHTML = '<tr><td colspan="8" class="muted">Sin registros</td></tr>';
        document.getElementById('pr-count').textContent = '';
        return;
      }
      tb.innerHTML = d.items.map(x => {
        const badge = x.status==='SUCCESS'?'badge-o' : x.status==='FAILED'?'badge-f' : x.status==='PROCESSING'?'badge-p':'badge-s';
        const caller = esc(x.caller_label || '-') + (x.phone_number ? '<br><span class="muted">'+esc(x.phone_number)+'</span>' : '');
        const changeHtml = (x.previous_url || x.new_url)
          ? ('<div style="font-size:12px"><span class="muted">De:</span> <code>' + esc(x.previous_url || '-') + '</code><br><span class="muted">A:</span> <code>' + esc(x.new_url || '-') + '</code></div>')
          : '<span class="muted">-</span>';
        const detail = x.status === 'FAILED'
          ? (x.error_message || x.error_code || 'Error')
          : (x.already_configured ? 'Ya configurado (sin cambios)' : (x.confirm_save_status || 'Guardado y verificado'));
        return \`<tr>
          <td>\${esc((x.created_at||'').replace('T',' '))}</td>
          <td><strong>\${esc(x.company||'-')}</strong></td>
          <td>\${caller}</td>
          <td><strong>\${esc(x.pos_id||'-')}</strong></td>
          <td><span class="badge-s">\${esc(x.operation||'-')}</span></td>
          <td>\${changeHtml}</td>
          <td><span class="\${badge}">\${esc(x.status)}</span></td>
          <td class="muted">\${esc(detail)}</td>
        </tr>\`;
      }).join('');
      document.getElementById('pr-count').textContent = d.total + ' registro(s)';
    }catch(e){
      document.querySelector('#tbl-pos-res tbody').innerHTML = '<tr><td colspan="8">Error: '+esc(e.message)+'</td></tr>';
    }
  }
  loadMacs(); loadHistory(); loadPosResources();
  setInterval(loadMacs, 10000);
  setInterval(loadHistory, 10000);
  setInterval(loadPosResources, 10000);
  </script>`;
  return layout('SuperFlex y Papelería', body, 'superflex', auth);
}

function renderRaffleLotteries(auth) {
  const body = `
  <h1>Loterías Rifas y Tómbolas</h1>
  <div class="section">
    <h2>Regla activa para hoy (Colombia)</h2>
    <p class="muted" id="rl-today">Cargando información del día...</p>
  </div>

  <div class="section">
    <h2>Ejecución automática diaria</h2>
    <div id="rl-auto-msg" class="msg"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap">
      <div>
        <div style="margin-bottom:4px">Estado: <span id="rl-auto-badge" class="badge-s">Cargando...</span></div>
        <div class="muted" id="rl-auto-info">Consultando configuración de creación automática diaria...</div>
      </div>
      <button type="button" id="rl-auto-toggle" class="btn secondary" disabled>Cargando...</button>
    </div>
  </div>

  <div class="section">
    <h2>Configuración de loterías por día y festivos</h2>
    <p class="muted" style="margin-top:0">Si la fecha corresponde a un festivo oficial en Colombia, el sistema aplica automáticamente la lotería configurada en <strong>Festivos</strong> con prioridad sobre el día de la semana.</p>
    <div id="rl-msg" class="msg"></div>
    <table id="tbl-lotteries">
      <thead>
        <tr>
          <th>Día o condición</th>
          <th>Código de lotería</th>
          <th>Estado</th>
          <th>Acciones</th>
        </tr>
      </thead>
      <tbody><tr><td colspan="4" class="muted">cargando...</td></tr></tbody>
    </table>

    <div id="rl-edit-box" class="inline-edit">
      <h3 style="margin-top:0">Editar lotería: <span id="rl-edit-label"></span></h3>
      <form id="f-edit-lottery" class="form-grid">
        <input type="hidden" id="rl-edit-key">
        <div>
          <label>Código de lotería *</label>
          <input id="rl-edit-code" type="number" min="1" step="1" required placeholder="Ej. 18">
        </div>
        <div>
          <label>Estado</label>
          <select id="rl-edit-active">
            <option value="1">Activo</option>
            <option value="0">Inactivo</option>
          </select>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <button type="submit" class="btn">Guardar cambios</button>
          <button type="button" id="rl-edit-cancel" class="btn secondary">Cancelar</button>
        </div>
      </form>
    </div>
  </div>

  <div class="section">
    <h2>Ejecución manual y control (SERVIRED / MULTIRED)</h2>
    <div id="rx-msg" class="msg"></div>
    <form id="f-exec-raffle" class="form-grid" style="margin-bottom:14px">
      <div>
        <label>Fecha de activación</label>
        <input id="rx-date" type="text" placeholder="AAAA-MM-DD" autocomplete="off">
      </div>
      <div>
        <label>Empresa</label>
        <select id="rx-company">
          <option value="ALL">Ambas (SERVIRED y MULTIRED)</option>
          <option value="SERVIRED">SERVIRED</option>
          <option value="MULTIRED">MULTIRED</option>
        </select>
      </div>
      <div>
        <button type="submit" id="rx-submit" class="btn">Crear y aprobar rifa</button>
      </div>
    </form>

    <h2>Registro de ejecuciones</h2>
    <span class="muted" id="rx-count"></span>
    <table id="tbl-execs">
      <thead>
        <tr>
          <th>Ejecución</th>
          <th>Fecha rifa</th>
          <th>Empresa</th>
          <th>Rifa</th>
          <th>Día / Festivo</th>
          <th>Lotería (Esp. / Sel.)</th>
          <th>Lotería</th>
          <th>Creación</th>
          <th>Configuración</th>
          <th>Aprobación</th>
          <th>Resultado</th>
          <th>Detalle / Error</th>
        </tr>
      </thead>
      <tbody><tr><td colspan="12" class="muted">cargando...</td></tr></tbody>
    </table>
  </div>

  <script>
  function esc(s){ return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function showMsg(id, txt, ok){
    const el = document.getElementById(id);
    if(!el) return;
    el.textContent = txt;
    el.className = 'msg ' + (ok ? 'ok' : 'err');
  }
  let lotteriesCache = [];
  let raffleAutoEnabled = null;

  function renderAutoSettings(d){
    raffleAutoEnabled = Boolean(d && d.autoEnabled);
    const badge = document.getElementById('rl-auto-badge');
    const info = document.getElementById('rl-auto-info');
    const btn = document.getElementById('rl-auto-toggle');
    if(badge){
      badge.className = raffleAutoEnabled ? 'badge-o' : 'badge-f';
      badge.textContent = raffleAutoEnabled ? 'Activa' : 'Desactivada';
    }
    if(info){
      const sched = esc((d && d.schedulerTime) || '05:00');
      const upd = d && d.updatedAt
        ? (' · Último cambio: ' + esc(String(d.updatedAt).replace('T', ' ')) + (d.updatedBy ? (' por ' + esc(d.updatedBy)) : ''))
        : '';
      info.innerHTML = raffleAutoEnabled
        ? ('La creación y aprobación automática diaria se ejecutará todos los días a las <strong>' + sched + '</strong> (hora Colombia).' + upd)
        : ('La ejecución automática diaria (' + sched + ' hora Colombia) se encuentra pausada hasta reactivarla.' + upd);
    }
    if(btn){
      btn.disabled = false;
      btn.className = raffleAutoEnabled ? 'btn danger' : 'btn';
      btn.textContent = raffleAutoEnabled ? 'Desactivar ejecución automática' : 'Activar ejecución automática';
    }
  }

  async function loadRaffleSettings(){
    try{
      const r = await fetch('/api/raffles/settings');
      if(!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      renderAutoSettings(d);
    }catch(e){
      const info = document.getElementById('rl-auto-info');
      if(info) info.textContent = 'Error cargando estado: ' + e.message;
    }
  }

  function openLotteryEdit(dayKey){
    const item = lotteriesCache.find(x => x.day_key === dayKey);
    if(!item) return;
    document.getElementById('rl-edit-key').value = item.day_key;
    document.getElementById('rl-edit-label').textContent = item.day_label;
    document.getElementById('rl-edit-code').value = String(item.lottery_code);
    document.getElementById('rl-edit-active').value = item.active ? '1' : '0';
    document.getElementById('rl-edit-box').style.display = 'block';
  }

  async function loadLotteries(){
    try{
      const r = await fetch('/api/raffles/lotteries');
      if(!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      lotteriesCache = d.items || [];

      const t = d.today || {};
      const todayEl = document.getElementById('rl-today');
      if(todayEl){
        const holText = t.isHoliday ? ('Sí (' + (t.holidayName || 'Festivo oficial') + ')') : 'No';
        todayEl.innerHTML = 'Fecha Colombia: <strong>' + esc(t.displayDate || '-') + '</strong> · Día: <strong>' + esc(t.dayLabel || '-') + '</strong> · Festivo: <strong>' + esc(holText) + '</strong> · Regla aplicada: <strong>' + esc(t.effectiveConfigKey || '-') + '</strong> (Lotería código <strong>' + esc(t.effectiveLotteryCode !== null && t.effectiveLotteryCode !== undefined ? t.effectiveLotteryCode : '-') + '</strong>)';
      }

      const tb = document.querySelector('#tbl-lotteries tbody');
      if(!lotteriesCache.length){
        tb.innerHTML = '<tr><td colspan="4" class="muted">Sin configuraciones registradas</td></tr>';
        return;
      }
      tb.innerHTML = lotteriesCache.map(item => {
        const badge = item.active ? '<span class="badge-o">Activo</span>' : '<span class="badge-f">Inactivo</span>';
        return \`<tr>
          <td><strong>\${esc(item.day_label)}</strong></td>
          <td><code>\${esc(item.lottery_code)}</code></td>
          <td>\${badge}</td>
          <td class="row-actions">
            <button type="button" class="btn small secondary" data-action="edit-lottery" data-key="\${esc(item.day_key)}">Editar</button>
          </td>
        </tr>\`;
      }).join('');
    }catch(e){
      document.querySelector('#tbl-lotteries tbody').innerHTML = '<tr><td colspan="4">Error: '+esc(e.message)+'</td></tr>';
    }
  }

  async function loadExecutions(){
    try{
      const r = await fetch('/api/raffles/executions?limit=50');
      if(!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      const items = d.items || [];
      const tb = document.querySelector('#tbl-execs tbody');
      if(!items.length){
        tb.innerHTML = '<tr><td colspan="12" class="muted">Sin ejecuciones registradas</td></tr>';
        document.getElementById('rx-count').textContent = '';
        return;
      }
      const badgeFor = (st) => {
        const s = String(st || '').toUpperCase();
        if(s === 'SUCCESS' || s === 'APROBADO' || s === 'ALREADY_APPROVED') return 'badge-o';
        if(s === 'FAILED') return 'badge-f';
        if(s === 'PROCESSING' || s === 'PENDING') return 'badge-p';
        return 'badge-s';
      };
      tb.innerHTML = items.map(x => {
        const fest = x.is_holiday ? ('Festivo' + (x.holiday_name ? ': ' + x.holiday_name : '')) : 'No festivo';
        const lotInfo = esc(x.expected_lottery_code) + ' / ' + esc(x.selected_lottery_code || '-') + (x.selected_lottery_name ? (' (' + esc(x.selected_lottery_name) + ')') : '');
        const detail = x.overall_status === 'FAILED'
          ? ((x.failed_stage ? '[' + x.failed_stage + '] ' : '') + (x.error_message || x.superflex_message || 'Error'))
          : (x.superflex_message || 'OK');
        return \`<tr>
          <td>\${esc((x.created_at||'').replace('T',' '))}</td>
          <td>\${esc(x.execution_date)}</td>
          <td><strong>\${esc(x.company)}</strong></td>
          <td>\${esc(x.raffle_name)} <span class="muted">(\${esc(x.short_name)})</span></td>
          <td>\${esc(x.day_of_week)} · \${esc(fest)}</td>
          <td>\${lotInfo}</td>
          <td><span class="\${badgeFor(x.lottery_selection_status)}">\${esc(x.lottery_selection_status)}</span></td>
          <td><span class="\${badgeFor(x.creation_status)}">\${esc(x.creation_status)}</span></td>
          <td><span class="\${badgeFor(x.configuration_status)}">\${esc(x.configuration_status)}</span></td>
          <td><span class="\${badgeFor(x.approval_status)}">\${esc(x.approval_status)}</span></td>
          <td><span class="\${badgeFor(x.overall_status)}">\${esc(x.overall_status)}</span></td>
          <td class="muted">\${esc(detail)}</td>
        </tr>\`;
      }).join('');
      document.getElementById('rx-count').textContent = (d.total || items.length) + ' ejecución(es)';
    }catch(e){
      document.querySelector('#tbl-execs tbody').innerHTML = '<tr><td colspan="12">Error: '+esc(e.message)+'</td></tr>';
    }
  }

  document.querySelector('#tbl-lotteries tbody').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action="edit-lottery"]');
    if(!btn) return;
    openLotteryEdit(btn.getAttribute('data-key'));
  });

  document.getElementById('rl-edit-cancel').addEventListener('click', () => {
    document.getElementById('rl-edit-box').style.display = 'none';
  });

  document.getElementById('f-edit-lottery').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const dayKey = document.getElementById('rl-edit-key').value;
    const rawCode = String(document.getElementById('rl-edit-code').value || '').trim();
    const active = document.getElementById('rl-edit-active').value === '1';
    if(!/^\\d+$/.test(rawCode) || Number(rawCode) <= 0){
      showMsg('rl-msg', 'El código de lotería debe ser numérico positivo mayor que cero.', false);
      return;
    }
    try{
      const r = await fetch('/api/raffles/lotteries/' + encodeURIComponent(dayKey), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lottery_code: Number(rawCode), active })
      });
      const d = await r.json().catch(() => ({}));
      if(!r.ok){
        showMsg('rl-msg', d.error || ('Error HTTP ' + r.status), false);
        return;
      }
      showMsg('rl-msg', d.message || 'Configuración actualizada correctamente.', true);
      document.getElementById('rl-edit-box').style.display = 'none';
      await loadLotteries();
    }catch(e){
      showMsg('rl-msg', 'Error guardando configuración: ' + e.message, false);
    }
  });

  const rxDateInp = document.getElementById('rx-date');
  if(rxDateInp && typeof TransferPicker !== 'undefined'){
    TransferPicker.date(rxDateInp);
  }

  document.getElementById('f-exec-raffle').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = document.getElementById('rx-submit');
    btn.disabled = true;
    btn.textContent = 'Ejecutando...';
    showMsg('rx-msg', 'Ejecutando creación y aprobación en SuperFlex, por favor espera...', true);
    try{
      const payload = {
        date: String(rxDateInp.value || '').trim() || undefined,
        company: document.getElementById('rx-company').value
      };
      const r = await fetch('/api/raffles/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const d = await r.json().catch(() => ({}));
      if(!r.ok && r.status !== 207){
        showMsg('rx-msg', d.error || ('Error HTTP ' + r.status), false);
      }else if(d.ok){
        showMsg('rx-msg', 'Proceso completado correctamente en SuperFlex.', true);
      }else{
        showMsg('rx-msg', 'El proceso finalizó con novedades; revise el registro de ejecuciones.', false);
      }
      await loadExecutions();
    }catch(e){
      showMsg('rx-msg', 'Error ejecutando proceso: ' + e.message, false);
    }finally{
      btn.disabled = false;
      btn.textContent = 'Crear y aprobar rifa';
    }
  });

  document.getElementById('rl-auto-toggle').addEventListener('click', async () => {
    if(raffleAutoEnabled === null) return;
    const btn = document.getElementById('rl-auto-toggle');
    const nextState = !raffleAutoEnabled;
    btn.disabled = true;
    btn.textContent = nextState ? 'Activando...' : 'Desactivando...';
    try{
      const r = await fetch('/api/raffles/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoEnabled: nextState })
      });
      const d = await r.json().catch(() => ({}));
      if(!r.ok){
        showMsg('rl-auto-msg', d.error || ('Error HTTP ' + r.status), false);
        await loadRaffleSettings();
        return;
      }
      renderAutoSettings(d);
      showMsg('rl-auto-msg', d.message || 'Estado actualizado correctamente.', true);
    }catch(e){
      showMsg('rl-auto-msg', 'Error actualizando estado: ' + e.message, false);
      await loadRaffleSettings();
    }
  });

  loadRaffleSettings();
  loadLotteries();
  loadExecutions();
  setInterval(loadExecutions, 15000);
  </script>`;
  return layout('Loterías Rifas y Tómbolas', body, 'rifas', auth);
}

function renderCashClosing(auth) {
  const body = `
  <h1>Cierre y Apertura de Cajas (BusinessNET)</h1>

  <div class="section">
    <h2>Ejecución automática diaria (06:30 a. m. Colombia)</h2>
    <div id="cc-auto-msg" class="msg"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap">
      <div>
        <div style="margin-bottom:4px">Estado: <span id="cc-auto-badge" class="badge-s">Cargando...</span></div>
        <div class="muted" id="cc-auto-info">Consultando configuración diaria...</div>
      </div>
      <button type="button" id="cc-auto-toggle" class="btn secondary" disabled>Cargando...</button>
    </div>
  </div>

  <div class="section">
    <h2>Resumen de operación y ejecución manual</h2>
    <div id="cc-run-msg" class="msg"></div>
    <p class="muted" id="cc-summary">Cargando fechas y estado de conexión...</p>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <button type="button" id="cc-run-btn" class="btn">Ejecutar cierre y apertura de hoy</button>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)">
        <input type="checkbox" id="cc-force"> Forzar si ya existe ejecución hoy
      </label>
    </div>
  </div>

  <div class="section">
    <h2>Registro de ejecuciones diarias</h2>
    <span class="muted" id="cc-count"></span>
    <div style="overflow-x:auto">
      <table id="tbl-cc-execs">
        <thead>
          <tr>
            <th>Fecha / Hora</th>
            <th>Cierre → Apertura</th>
            <th>Mov. MULTIRED</th>
            <th>Mov. SERVIRED</th>
            <th>Período Diario</th>
            <th>Períodos Zonas</th>
            <th>Apertura Día / Zonas</th>
            <th>Validación</th>
            <th>Correo</th>
            <th>Estado</th>
            <th>Acciones / Detalle</th>
          </tr>
        </thead>
        <tbody><tr><td colspan="11" class="muted">cargando...</td></tr></tbody>
      </table>
    </div>
  </div>

  <script>
  function esc(s){ return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function showMsg(id, txt, ok){
    const el = document.getElementById(id);
    if(!el) return;
    el.textContent = txt;
    el.className = 'msg ' + (ok ? 'ok' : 'err');
  }
  let ccAutoEnabled = null;

  function badgeFor(st){
    const s = String(st || '').toUpperCase();
    if(s === 'SUCCESS' || s === 'ALREADY_OPEN') return 'badge-o';
    if(s === 'SKIPPED_ALREADY_CLOSED') return 'badge-s';
    if(s === 'FAILED' || s === 'PARTIAL_EMAIL_FAILED') return 'badge-f';
    if(s === 'PROCESSING' || s === 'PENDING') return 'badge-p';
    return 'badge-s';
  }

  function renderSettings(d){
    ccAutoEnabled = Boolean(d && d.autoEnabled);
    const badge = document.getElementById('cc-auto-badge');
    const info = document.getElementById('cc-auto-info');
    const btn = document.getElementById('cc-auto-toggle');
    if(badge){
      badge.className = ccAutoEnabled ? 'badge-o' : 'badge-f';
      badge.textContent = ccAutoEnabled ? 'Activa' : 'Desactivada';
    }
    if(info){
      const sched = esc((d && d.schedulerTime) || '06:30');
      const upd = d && d.updatedAt
        ? (' · Último cambio: ' + esc(String(d.updatedAt).replace('T', ' ')) + (d.updatedBy ? (' por ' + esc(d.updatedBy)) : ''))
        : '';
      info.innerHTML = ccAutoEnabled
        ? ('Se ejecuta todos los días (incluidos fines de semana y festivos) a las <strong>' + sched + '</strong> (hora Colombia).' + upd)
        : ('La ejecución automática diaria (' + sched + ' hora Colombia) se encuentra pausada.' + upd);
    }
    if(btn){
      btn.disabled = false;
      btn.className = ccAutoEnabled ? 'btn danger' : 'btn';
      btn.textContent = ccAutoEnabled ? 'Desactivar ejecución automática' : 'Activar ejecución automática';
    }
    const summary = document.getElementById('cc-summary');
    if(summary && d){
      const td = d.todayDates || {};
      const bnetTxt = d.bnetConfigured ? '<span class="badge-o">Configurado</span>' : '<span class="badge-f">Faltan credenciales</span>';
      const mailTxt = d.emailConfigured ? '<span class="badge-o">Apps Script listo (' + esc(d.recipientsCount) + ' destinatarios)</span>' : '<span class="badge-p">Apps Script pendiente en .env</span>';
      summary.innerHTML = 'Cerrar fecha: <strong>' + esc(td.closeDateDisplay || '-') + '</strong> · Abrir fecha: <strong>' + esc(td.openDateDisplay || '-') + '</strong> · BusinessNET: ' + bnetTxt + ' · Correo: ' + mailTxt;
    }
  }

  async function loadSettings(){
    try{
      const r = await fetch('/api/cash-closing/settings');
      if(!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      renderSettings(d);
    }catch(e){
      const info = document.getElementById('cc-auto-info');
      if(info) info.textContent = 'Error cargando configuración: ' + e.message;
    }
  }

  async function loadExecutions(){
    try{
      const r = await fetch('/api/cash-closing/executions?limit=30');
      if(!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      const items = d.items || [];
      const tb = document.querySelector('#tbl-cc-execs tbody');
      if(!items.length){
        tb.innerHTML = '<tr><td colspan="11" class="muted">Sin ejecuciones registradas</td></tr>';
        document.getElementById('cc-count').textContent = '';
        return;
      }
      tb.innerHTML = items.map(function(x){
        const openSummary = [
          'D:' + (x.open_daily_period_status || '-'),
          'S:' + (x.open_servired_status || '-'),
          'M:' + (x.open_multired_status || '-')
        ].join(' | ');
        const shotBtn = x.screenshot_path
          ? '<a class="btn small secondary" target="_blank" rel="noopener" href="/api/cash-closing/executions/' + encodeURIComponent(x.id) + '/screenshot">Ver captura</a>'
          : '';
        const resendBtn = x.final_validation_status === 'SUCCESS' && x.email_status !== 'SUCCESS'
          ? '<button type="button" class="btn small" data-action="resend-email" data-id="' + esc(x.id) + '">Reenviar correo</button>'
          : '';
        const detailTxt = x.overall_status === 'SUCCESS'
          ? ('Enviado a ' + (x.email_recipients_count || 0) + ' destinatarios')
          : ((x.failed_stage ? '[' + x.failed_stage + '] ' : '') + (x.error_message || x.email_error || ''));
        return '<tr>' +
          '<td>' + esc(x.started_at || x.created_at || '-') + '</td>' +
          '<td><strong>' + esc(x.close_date) + '</strong> → <strong>' + esc(x.open_date) + '</strong></td>' +
          '<td><span class="' + badgeFor(x.close_multired_status) + '">' + esc(x.close_multired_status) + '</span></td>' +
          '<td><span class="' + badgeFor(x.close_servired_status) + '">' + esc(x.close_servired_status) + '</span></td>' +
          '<td><span class="' + badgeFor(x.close_daily_period_status) + '">' + esc(x.close_daily_period_status) + '</span></td>' +
          '<td><span class="' + badgeFor(x.close_zone_periods_status) + '">' + esc(x.close_zone_periods_status) + '</span></td>' +
          '<td class="muted">' + esc(openSummary) + '</td>' +
          '<td><span class="' + badgeFor(x.final_validation_status) + '">' + esc(x.final_validation_status) + '</span></td>' +
          '<td><span class="' + badgeFor(x.email_status) + '">' + esc(x.email_status) + '</span></td>' +
          '<td><span class="' + badgeFor(x.overall_status) + '">' + esc(x.overall_status) + '</span></td>' +
          '<td class="row-actions">' + shotBtn + resendBtn + '<div class="muted">' + esc(detailTxt) + '</div></td>' +
          '</tr>';
      }).join('');
      document.getElementById('cc-count').textContent = (d.total || items.length) + ' ejecución(es)';
    }catch(e){
      document.querySelector('#tbl-cc-execs tbody').innerHTML = '<tr><td colspan="11">Error: ' + esc(e.message) + '</td></tr>';
    }
  }

  document.getElementById('cc-auto-toggle').addEventListener('click', async function(){
    if(ccAutoEnabled === null) return;
    const btn = document.getElementById('cc-auto-toggle');
    const nextState = !ccAutoEnabled;
    btn.disabled = true;
    btn.textContent = nextState ? 'Activando...' : 'Desactivando...';
    try{
      const r = await fetch('/api/cash-closing/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoEnabled: nextState })
      });
      const d = await r.json().catch(function(){ return {}; });
      if(!r.ok){
        showMsg('cc-auto-msg', d.error || ('Error HTTP ' + r.status), false);
        await loadSettings();
        return;
      }
      renderSettings(d);
      showMsg('cc-auto-msg', d.message || 'Estado actualizado.', true);
    }catch(e){
      showMsg('cc-auto-msg', 'Error actualizando estado: ' + e.message, false);
      await loadSettings();
    }
  });

  document.getElementById('cc-run-btn').addEventListener('click', async function(){
    const force = document.getElementById('cc-force').checked;
    if(!confirm('¿Confirmas ejecutar ahora el cierre del día anterior y apertura de hoy en BusinessNET (SERVIRED y MULTIRED)?')) return;
    const btn = document.getElementById('cc-run-btn');
    btn.disabled = true;
    btn.textContent = 'Ejecutando...';
    showMsg('cc-run-msg', 'Ejecutando cierre y apertura en BusinessNET, por favor espera...', true);
    try{
      const r = await fetch('/api/cash-closing/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: force })
      });
      const d = await r.json().catch(function(){ return {}; });
      if(d.skippedDuplicate){
        showMsg('cc-run-msg', 'El cierre/apertura de hoy ya fue ejecutado previamente.', true);
      }else if(d.ok){
        showMsg('cc-run-msg', 'Cierre, apertura, validación, captura y correo completados correctamente.', true);
      }else{
        showMsg('cc-run-msg', (d.error || 'Ocurrió un inconveniente durante el proceso.'), false);
      }
      await loadExecutions();
    }catch(e){
      showMsg('cc-run-msg', 'Error ejecutando proceso: ' + e.message, false);
    }finally{
      btn.disabled = false;
      btn.textContent = 'Ejecutar cierre y apertura de hoy';
    }
  });

  document.querySelector('#tbl-cc-execs tbody').addEventListener('click', async function(ev){
    const btn = ev.target.closest('button[data-action="resend-email"]');
    if(!btn) return;
    const id = btn.getAttribute('data-id');
    btn.disabled = true;
    btn.textContent = 'Enviando...';
    try{
      const r = await fetch('/api/cash-closing/executions/' + encodeURIComponent(id) + '/resend-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      const d = await r.json().catch(function(){ return {}; });
      if(!r.ok || !d.ok){
        showMsg('cc-run-msg', d.error || ('Error HTTP ' + r.status), false);
      }else{
        showMsg('cc-run-msg', 'Correo reenviado correctamente.', true);
      }
      await loadExecutions();
    }catch(e){
      showMsg('cc-run-msg', 'Error reenviando correo: ' + e.message, false);
      btn.disabled = false;
      btn.textContent = 'Reenviar correo';
    }
  });

  loadSettings();
  loadExecutions();
  setInterval(loadExecutions, 15000);
  </script>`;
  return layout('Cierre y Apertura de Cajas', body, 'cashclosing', auth);
}

function renderCartera(auth) {
  const isAdmin = auth && auth.role === 'admin';
  const body = `
  <h1>CARTERA — Sincronización Automática Oracle BNET → SuperFlex</h1>
  <p class="muted">Consulta automáticamente en Oracle BusinessNET los usuarios en estado <strong>B</strong> (registrados por <code>CP31539438</code>) y los bloquea en SuperFlex Security (<code>39627</code> = MULTIRED, <code>39628</code> = SERVIRED). Si un usuario deja de estar en estado <strong>B</strong>, se desbloquea automáticamente.</p>

  <div class="section">
    <h2>Estado de sincronización automática</h2>
    <div id="ct-msg" class="msg"></div>
    <div class="row-actions" style="align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:12px;">
      <span id="ct-conn-badge" class="status warn">Consultando...</span>
      <span id="ct-auto-badge" class="status warn">Consultando...</span>
      ${isAdmin ? '<button id="ct-toggle-btn" class="btn secondary" onclick="toggleAutoSync()">Cambiar estado</button>' : ''}
      <button id="ct-sync-btn" class="btn" onclick="triggerManualSync()">Sincronizar ahora con Oracle</button>
    </div>
    <div id="ct-last-sync" class="muted">Cargando último estado...</div>
    <p id="ct-busy" class="muted" style="display:none;margin-top:10px;">⏳ Sincronizando con Oracle BNET y SuperFlex Security, por favor espera...</p>
  </div>

  <div class="section">
    <h2>Usuarios bloqueados actualmente por CARTERA (<span id="ct-active-count">0</span>)</h2>
    <div class="filters">
      <input id="f-ct-doc" placeholder="Filtrar por identificación">
      <select id="f-ct-company">
        <option value="">Todas las empresas</option>
        <option value="SERVIRED">SERVIRED (39628)</option>
        <option value="MULTIRED">MULTIRED (39627)</option>
      </select>
      <button class="btn secondary" onclick="loadBlocks()">Filtrar</button>
      <button class="btn secondary" onclick="clearBlockFilters()">Limpiar</button>
    </div>
    <table id="tbl-ct-blocks"><thead><tr>
      <th>Identificación</th><th>Nombre</th><th>Empresa</th><th>Fecha y hora bloqueo</th><th>Origen</th><th>Estado</th>
    </tr></thead><tbody><tr><td colspan="6" class="muted">cargando...</td></tr></tbody></table>
  </div>

  <div class="section">
    <h2>Historial de bloqueos y desbloqueos</h2>
    <div class="filters">
      <input id="f-cth-doc" placeholder="Buscar identificación">
      <select id="f-cth-company">
        <option value="">Todas las empresas</option>
        <option value="SERVIRED">SERVIRED (39628)</option>
        <option value="MULTIRED">MULTIRED (39627)</option>
      </select>
      <select id="f-cth-status">
        <option value="">Todos los estados</option>
        <option value="BLOCKED">Bloqueado</option>
        <option value="UNBLOCKED">Desbloqueado</option>
      </select>
      <button class="btn secondary" onclick="loadHistory()">Buscar</button>
    </div>
    <table id="tbl-ct-history"><thead><tr>
      <th>Identificación</th><th>Empresa</th><th>Estado</th><th>Bloqueado por / Fecha</th><th>Desbloqueado por / Fecha</th><th>Detalle</th>
    </tr></thead><tbody><tr><td colspan="6" class="muted">cargando...</td></tr></tbody></table>
  </div>

  <script>
  let _ctAutoEnabled = true;
  let _ctInFlight = false;
  function esc(v){ return String(v==null?'':v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function showMsg(text, ok){
    const el = document.getElementById('ct-msg');
    el.className = 'msg ' + (ok ? 'ok' : 'err');
    el.textContent = text;
  }
  function compBadge(c){
    return c === 'SERVIRED' ? '<span class="badge-s">SERVIRED (39628)</span>' : '<span class="badge-o">MULTIRED (39627)</span>';
  }
  function setBusy(busy){
    _ctInFlight = busy;
    document.getElementById('ct-sync-btn').disabled = busy;
    const toggleBtn = document.getElementById('ct-toggle-btn');
    if (toggleBtn) toggleBtn.disabled = busy;
    document.getElementById('ct-busy').style.display = busy ? 'block' : 'none';
  }
  async function loadSettings(){
    try{
      const r = await fetch('/api/cartera/settings');
      if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      _ctAutoEnabled = !!d.autoSyncEnabled;
      document.getElementById('ct-active-count').textContent = d.activeBlocksCount ?? 0;
      const conn = document.getElementById('ct-conn-badge');
      conn.className = 'status ' + (d.configured ? 'ok' : 'bad');
      conn.textContent = d.configured ? ('Oracle configurado (' + d.oracleHost + '/' + d.oracleSid + ')') : 'Faltan credenciales Oracle en .env';
      const auto = document.getElementById('ct-auto-badge');
      auto.className = 'status ' + (_ctAutoEnabled ? 'ok' : 'warn');
      const ivMs = d.pollIntervalMs || 30000;
      const ivText = ivMs < 60000 ? (Math.round(ivMs/1000) + ' seg') : (Math.round(ivMs/60000) + ' min');
      auto.textContent = _ctAutoEnabled ? ('Automático ACTIVO (cada ' + ivText + ')') : 'Automático DESACTIVADO';
      const toggleBtn = document.getElementById('ct-toggle-btn');
      if (toggleBtn) toggleBtn.textContent = _ctAutoEnabled ? 'Desactivar automático' : 'Activar automático';
      const ls = d.lastSync || {};
      const box = document.getElementById('ct-last-sync');
      if(ls.lastRunAt){
        box.textContent = 'Última ejecución (' + ls.lastRunAt + ' · ' + (ls.triggeredBy || '-') + '): Oracle=' + (ls.oracleTotal||0) + ' | Bloqueados=' + (ls.blockedCount||0) + ' | Desbloqueados=' + (ls.unblockedCount||0) + ' | Ya bloqueados=' + (ls.alreadyBlockedCount||0) + ' | Diferidos=' + (ls.deferredCount||0) + ' | Fallos=' + (ls.failedCount||0) + (ls.error ? (' | Error: ' + ls.error) : '');
      } else {
        box.textContent = 'Aún no se ha ejecutado ninguna sincronización desde el último arranque.';
      }
    }catch(e){
      document.getElementById('ct-last-sync').textContent = 'Error consultando configuración: ' + e.message;
    }
  }
  async function toggleAutoSync(){
    if(_ctInFlight) return;
    setBusy(true);
    try{
      const r = await fetch('/api/cartera/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSyncEnabled: !_ctAutoEnabled }),
      });
      const d = await r.json().catch(()=>({}));
      if(r.ok){
        showMsg(d.autoSyncEnabled ? 'Sincronización automática ACTIVADA.' : 'Sincronización automática DESACTIVADA.', true);
      } else {
        showMsg(d.error || 'No se pudo actualizar el estado.', false);
      }
      await loadSettings();
    }finally{ setBusy(false); }
  }
  async function triggerManualSync(){
    if(_ctInFlight) return;
    setBusy(true);
    try{
      const r = await fetch('/api/cartera/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      const d = await r.json().catch(()=>({}));
      if(r.ok && d.ok){
        showMsg('Sincronización completada: ' + d.blockedCount + ' bloqueados, ' + d.unblockedCount + ' desbloqueados, ' + d.deferredCount + ' diferidos.', true);
      } else {
        showMsg(d.error || ('Sincronización omitida: ' + (d.reason || 'sin detalle')), false);
      }
      await loadSettings();
      await loadBlocks();
      await loadHistory();
    }catch(e){
      showMsg('Error de conexión: ' + e.message, false);
    }finally{ setBusy(false); }
  }
  async function loadBlocks(){
    try{
      const params = new URLSearchParams();
      const doc = document.getElementById('f-ct-doc').value.trim();
      const comp = document.getElementById('f-ct-company').value;
      if(doc) params.set('document', doc);
      if(comp) params.set('company', comp);
      const r = await fetch('/api/cartera/blocks?' + params.toString());
      if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      const tb = document.querySelector('#tbl-ct-blocks tbody');
      if(!d.items || d.items.length === 0){
        tb.innerHTML = '<tr><td colspan="6" class="muted">No hay usuarios bloqueados por CARTERA con esos filtros.</td></tr>';
        return;
      }
      tb.innerHTML = d.items.map(it => \`<tr>
        <td><strong>\${esc(it.document)}</strong></td>
        <td>\${esc(it.user_full_name || '—')}</td>
        <td>\${compBadge(it.company)}</td>
        <td>\${esc((it.blocked_at || '').replace('T', ' '))}</td>
        <td>\${esc(it.blocked_by || 'oracle-sync')}</td>
        <td><span class="status bad">BLOQUEADO</span></td>
      </tr>\`).join('');
    }catch(e){
      document.querySelector('#tbl-ct-blocks tbody').innerHTML = '<tr><td colspan="6">Error cargando bloqueos: '+esc(e.message)+'</td></tr>';
    }
  }
  function clearBlockFilters(){
    document.getElementById('f-ct-doc').value = '';
    document.getElementById('f-ct-company').value = '';
    loadBlocks();
  }
  async function loadHistory(){
    try{
      const params = new URLSearchParams();
      const doc = document.getElementById('f-cth-doc').value.trim();
      const comp = document.getElementById('f-cth-company').value;
      const st = document.getElementById('f-cth-status').value;
      if(doc) params.set('document', doc);
      if(comp) params.set('company', comp);
      if(st) params.set('status', st);
      const r = await fetch('/api/cartera/history?' + params.toString());
      if(!r.ok) throw new Error(r.status);
      const d = await r.json();
      const tb = document.querySelector('#tbl-ct-history tbody');
      if(!d.items || d.items.length === 0){
        tb.innerHTML = '<tr><td colspan="6" class="muted">Sin registros en el historial.</td></tr>';
        return;
      }
      tb.innerHTML = d.items.map(it => \`<tr>
        <td><strong>\${esc(it.document)}</strong></td>
        <td>\${compBadge(it.company)}</td>
        <td>\${it.status === 'BLOCKED' ? '<span class="status bad">BLOQUEADO</span>' : '<span class="status ok">DESBLOQUEADO</span>'}</td>
        <td>\${esc(it.blocked_by || '—')}<br><span class="muted">\${esc((it.blocked_at || '').replace('T', ' '))}</span></td>
        <td>\${it.unblocked_by ? esc(it.unblocked_by) + '<br><span class="muted">' + esc((it.unblocked_at || '').replace('T', ' ')) + '</span>' : '—'}</td>
        <td class="muted">\${esc(it.status === 'UNBLOCKED' ? (it.unblock_message || '') : (it.block_message || ''))}</td>
      </tr>\`).join('');
    }catch(e){
      document.querySelector('#tbl-ct-history tbody').innerHTML = '<tr><td colspan="6">Error cargando historial: '+esc(e.message)+'</td></tr>';
    }
  }
  function refreshAll(){
    if(_ctInFlight) return;
    loadSettings();
    loadBlocks();
    loadHistory();
  }
  document.getElementById('f-ct-company').addEventListener('change', loadBlocks);
  document.getElementById('f-ct-doc').addEventListener('keydown', (e) => { if(e.key === 'Enter') loadBlocks(); });
  document.getElementById('f-cth-company').addEventListener('change', loadHistory);
  document.getElementById('f-cth-status').addEventListener('change', loadHistory);
  document.getElementById('f-cth-doc').addEventListener('keydown', (e) => { if(e.key === 'Enter') loadHistory(); });
  refreshAll();
  setInterval(refreshAll, 10000);
  </script>`;
  return layout('Cartera — Oracle BNET', body, 'cartera', auth);
}

module.exports = {
  renderDashboard,
  renderHistory,
  renderDetail,
  renderNumbers,
  renderUsers,
  renderSchedules,
  renderScheduleNew,
  renderSuperflex,
  renderRaffleLotteries,
  renderCashClosing,
  renderCartera,
  renderLogin,
  layout,
};

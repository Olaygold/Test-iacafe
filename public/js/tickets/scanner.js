// scanner.js
// Requires jose in the page HTML before this script:
// <script src="https://cdn.jsdelivr.net/npm/jose@5.2.4/dist/browser/index.min.js"></script>
import { BrowserQRCodeReader } from 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.4/+esm';

(async () => {
  console.log('[Scanner] init');
  if (!window.jose) {
    console.error('[Scanner] jose not loaded on page. Add the script tag before scanner.js');
  } else {
    console.log('[Scanner] jose ok');
  }

  const video = document.getElementById('video');
  const statusBar = document.getElementById('statusBar');
  const modeSel = document.getElementById('mode');
  const eventIdInput = document.getElementById('eventId');
  const loadBtn = document.getElementById('loadBtn');
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const testBtn = document.getElementById('testBtn');
  const evInfo = document.getElementById('evInfo');
  const occ = document.getElementById('occ');

  let codeReader = null;
  let manifest = null;
  let publicKey = null;
  let usedSet = new Set();
  let sounds = {};
  let es = null;
  let currentEventId = null;

  // -------- helpers --------
  function speak(text){
    try { const u = new SpeechSynthesisUtterance(text); u.rate=1.05; speechSynthesis.speak(u); } catch {}
  }
  function flash(text, color='#0a0'){
    statusBar.textContent = text;
    statusBar.style.background = color;
  }
  function preloadSounds(){
    sounds = {
      success: new Audio('/assets/sounds/success.mp3'),
      vip:     new Audio('/assets/sounds/vip.mp3'),
      warn:    new Audio('/assets/sounds/warn.mp3')
    };
    for (const k of Object.keys(sounds)) { try { sounds[k].load(); } catch {} }
  }
  async function importJWK(jwk){
    console.log('[Scanner] importJWK', jwk?.kty, jwk?.crv ? `crv=${jwk.crv}` : '(no crv)');
    return await window.jose.importJWK(jwk, 'EdDSA');
  }
  async function hashJti(salt, jti){
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + jti));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
  }
  function b64urlToJSON(b64url) {
    try {
      const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(atob(b64));
    } catch (e) { console.warn('[Scanner] b64urlToJSON failed', e); return null; }
  }
  function peekPayload(token) {
    const parts = (token || '').split('.');
    if (parts.length !== 3) return null;
    return b64urlToJSON(parts[1]);
  }

  // -------- manifest + SSE --------
  async function loadManifest(eid){
    console.log('[Scanner] loadManifest eid=', eid);
    const r = await fetch(`/api/tickets/manifest/${eid}`, { credentials:'include' });
    if (!r.ok) {
      const txt = await r.text().catch(()=>r.statusText);
      console.warn('[Scanner] manifest fetch failed', r.status, txt);
      throw new Error(`manifest_${r.status}`);
    }
    let j;
    try {
      j = await r.json();
    } catch (e) {
      console.warn('[Scanner] manifest JSON parse error', e);
      throw e;
    }
    if (!j.success) {
      console.warn('[Scanner] manifest success=false', j);
      throw new Error(j.msg || 'Manifest failed');
    }
    manifest = j;
    console.log('[Scanner] manifest ok',
      { event: j.event?.id, name: j.event?.name, used_hashes: j.used_hashes?.length, policy: j.policy?.type });

    try {
      publicKey = await importJWK(j.public_key_jwk);
      console.log('[Scanner] publicKey imported');
    } catch (e) {
      console.error('[Scanner] importJWK failed', e, j.public_key_jwk);
      throw e;
    }

    usedSet = new Set(j.used_hashes || []);
    evInfo.textContent = `${j.event.name} • Ends ${j.event.ends_at ? new Date(j.event.ends_at).toLocaleString() : '–'}`;
    occ.textContent = `Inside: ${j.occupancy?.in || 0} • Exited: ${j.occupancy?.exited || 0}`;

    // SSE
    if (es) { try { es.close(); } catch {} es = null; }
    es = new EventSource(`/api/tickets/events/${eid}/stream`, { withCredentials:true });
    es.onopen = () => console.log('[Scanner] SSE open for event', eid);
    es.onerror = (err) => console.warn('[Scanner] SSE error', err);
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data || '{}');
        if (data.type === 'used_in_add') { usedSet.add(data.hash); /* console.log('[Scanner] used add', data); */ }
        if (data.type === 'used_in_remove') { usedSet.delete(data.hash); /* console.log('[Scanner] used remove', data); */ }
        if (data.type === 'hint_refresh') {
          fetch(`/api/tickets/manifest/${eid}`, { credentials:'include' })
            .then(r => r.json()).then(j2 => {
              if (j2?.success) {
                occ.textContent = `Inside: ${j2.occupancy?.in || 0} • Exited: ${j2.occupancy?.exited || 0}`;
              }
            }).catch(()=>{});
        }
      } catch (e) {
        console.warn('[Scanner] SSE parse error', e);
      }
    };
  }

  async function ensureManifestForToken(rawToken) {
    const hint = peekPayload(rawToken);
    console.log('[Scanner] peek eid from token:', hint?.eid, 'currentEventId=', currentEventId);
    if (!hint || !hint.eid) throw new Error('no_eid');
    if (!currentEventId || Number(currentEventId) !== Number(hint.eid)) {
      await loadManifest(Number(hint.eid));
      currentEventId = Number(hint.eid);
    }
    return hint;
  }

  async function verifyTokenOffline(token){
    const verified = await window.jose.jwtVerify(token, publicKey, { issuer:'iacafe' });
    console.log('[Scanner] jwt ok payload', verified.payload);
    return verified.payload; // { tid, eid, jti, ttype }
  }

  // -------- UI events --------
  loadBtn.addEventListener('click', async () => {
    try {
      const eid = Number(eventIdInput.value);
      console.log('[Scanner] manual load click, eid=', eid);
      if (!eid) return flash('Enter event id', '#a00');
      currentEventId = eid;
      await loadManifest(eid);
      flash('Manifest loaded. Ready.', '#0a0');
    } catch (e) {
      console.warn('[Scanner] manual load failed', e);
      flash('Load failed', '#a00');
    }
  });

  testBtn.addEventListener('click', () => {
    preloadSounds(); speak('Scanner ready');
    console.log('[Scanner] sounds/voice ready');
    flash('Voice & sounds ready', '#0a0');
  });

  startBtn.addEventListener('click', async () => {
    try {
      preloadSounds();
      codeReader = new BrowserQRCodeReader();
      console.log('[Scanner] camera starting');
      codeReader.decodeFromVideoDevice(undefined, video, async (result, err) => {
        if (!result) {
          // err can be noisy; log only severe cases
          return;
        }
        const raw = (result.getText() || '').trim();
        console.log('[Scanner] scan -> token length:', raw.length);
        if (!raw) { sounds.warn?.play(); return flash('Empty QR', '#a00'); }

        // 1) Ensure we’re using the correct event key from QR
        try {
          await ensureManifestForToken(raw);
        } catch (e) {
          console.warn('[Scanner] ensureManifestForToken failed:', e);
          sounds.warn?.play(); return flash('Failed to load manifest for this ticket', '#a00');
        }

        // 2) Verify signature offline with correct public key
        let payload;
        try {
          payload = await verifyTokenOffline(raw);
        } catch (e) {
          console.warn('[Scanner] jwtVerify failed:', e);
          sounds.warn?.play(); speak('Invalid ticket'); return flash('Invalid ticket', '#a00');
        }

        // 3) Double-check event match (defensive)
        if (String(payload.eid) !== String(currentEventId)) {
          console.warn('[Scanner] eid mismatch', { tokenEid: payload.eid, currentEventId });
          sounds.warn?.play(); speak('Wrong event'); return flash('Wrong event', '#a00');
        }

        // 4) Duplicate check (local set)
        const salt = manifest.salt;
        const jh = await hashJti(salt, payload.jti);
        const mode = modeSel.value;
        console.log('[Scanner] mode:', mode, 'tid:', payload.tid, 'jh used?', usedSet.has(jh));
        if (usedSet.has(jh) && mode === 'in') {
          sounds.warn?.play(); speak('Already used'); return flash('Already used', '#a00');
        }

        // 5) Visual and audio cues
        const meta = manifest.ticket_types[String(payload.ttype)] || {};
        const color = meta.color_hex || '#0a0';
        const phrase = meta.voice_phrase || (mode === 'out' ? 'Exit granted' : (meta.level ? `${meta.level} admitted` : 'Admitted'));
        const snd = mode === 'out' ? 'success' : (meta.sound_key || (/vip|gold/i.test(meta.name||'') ? 'vip' : 'success'));
        flash(phrase, color);
        try { sounds[snd]?.play(); } catch {}
        speak(phrase);

        // 6) Server claim (atomic)
        fetch('/api/tickets/claim', {
          method:'POST',
          headers:{ 'Content-Type':'application/json' },
          credentials:'include',
          body: JSON.stringify({ token: raw, mode })
        })
        .then(async r => {
          let data = null;
          try { data = await r.json(); } catch (e) { console.warn('[Scanner] claim JSON parse error', e); }
          console.log('[Scanner] claim response', r.status, data);
          return data || {};
        })
        .then(resp => {
          if (resp.ok) {
            if (mode === 'in') usedSet.add(jh);
            if (mode === 'out') usedSet.delete(jh);
          } else {
            try { sounds.warn?.play(); } catch {}
            switch (resp.result || resp.reason) {
              case 'already_in':        flash('Duplicate detected', '#a00'); speak('Duplicate'); break;
              case 'already_out':       flash('Already out', '#a00'); speak('Already out'); break;
              case 'reentry_denied':    flash('Re-entry denied', '#a00'); speak('Re-entry denied'); break;
              case 'reentry_window_closed': flash('Re-entry closed', '#a00'); speak('Re-entry closed'); break;
              case 'revoked':           flash('Revoked', '#a00'); speak('Revoked'); break;
              case 'refunded':          flash('Refunded', '#a00'); speak('Refunded'); break;
              default:                  flash('Error', '#a00'); break;
            }
          }
        })
        .catch((e) => { console.warn('[Scanner] claim fetch error', e); try { sounds.warn?.play(); } catch {}; flash('Network error', '#a00'); });
      });
      flash('Scanner started', '#0a0');
    } catch (e) {
      console.error('[Scanner] camera error', e);
      flash('Camera error', '#a00');
    }
  });

  stopBtn.addEventListener('click', () => {
    try { codeReader?.reset(); console.log('[Scanner] camera stopped'); } catch (e) { console.warn('[Scanner] camera stop warn', e); }
    flash('Stopped', '#444');
  });

  // Auto-fill eventId if query param present (optional manual preload)
  const p = new URLSearchParams(location.search);
  const qid = Number(p.get('event'));
  if (qid) { console.log('[Scanner] query event preload', qid); eventIdInput.value = qid; loadBtn.click(); }
})();

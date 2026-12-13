// Market Party — online play transport. Two browsers talk directly over a
// WebRTC data channel; the free public PeerJS service only introduces them
// (no game data passes through it). A room is a 4-letter code.
//
// openRoom(role, code, handlers) resolves to { send(msg), close() } once the
// room exists (host) or the request is on its way (guest). Handlers:
//   onOpen()        the other player is connected
//   onMessage(msg)  a JSON message from them
//   onClose()       they left or the link dropped
//   onError(text)   couldn't set up / join ("taken" = host code collision)
//
// Dev aid: with ?net=local in the URL, two tabs of the same browser pair up
// over a BroadcastChannel instead — no internet needed.

const PEER_SRC = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
const PREFIX = 'marketparty-v1-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O — easy to read aloud

export function makeCode() {
  let code = '';
  for (let i = 0; i < 4; i++) code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return code;
}

export function cleanCode(text) {
  return (text || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}

let peerJsLoading = null;
function loadPeerJs() {
  if (window.Peer) return Promise.resolve();
  if (!peerJsLoading) {
    peerJsLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PEER_SRC;
      script.onload = resolve;
      script.onerror = () => {
        peerJsLoading = null;
        reject(new Error('load'));
      };
      document.head.appendChild(script);
    });
  }
  return peerJsLoading;
}

export function openRoom(role, code, handlers) {
  const local = new URLSearchParams(location.search).get('net') === 'local';
  return local ? openLocalRoom(role, code, handlers) : openPeerRoom(role, code, handlers);
}

async function openPeerRoom(role, code, handlers) {
  try {
    await loadPeerJs();
  } catch {
    handlers.onError('Could not load the online-play library — check your internet connection.');
    return { send() {}, close() {} };
  }
  let conn = null;
  let closed = false;
  const peer = role === 'host' ? new window.Peer(PREFIX + code) : new window.Peer();

  const wire = (c) => {
    conn = c;
    c.on('open', () => handlers.onOpen());
    c.on('data', (data) => handlers.onMessage(data));
    c.on('close', () => { if (!closed) handlers.onClose(); });
    c.on('error', () => { if (!closed) handlers.onClose(); });
  };

  peer.on('error', (err) => {
    if (closed) return;
    if (err.type === 'unavailable-id') handlers.onError('taken');
    else if (err.type === 'peer-unavailable') handlers.onError('No game found with that code. Check it and try again.');
    else if (conn?.open) return; // matchmaking hiccup mid-game: the direct link is unaffected
    else handlers.onError('Could not reach the matchmaking service. Check your connection and try again.');
  });
  // Losing the matchmaking socket doesn't hurt a game in progress, but a host
  // still waiting for their friend needs it back.
  peer.on('disconnected', () => { if (!closed && !conn) peer.reconnect(); });

  if (role === 'host') {
    peer.on('connection', (c) => {
      if (conn) return c.close(); // room is full
      wire(c);
    });
  } else {
    peer.on('open', () => wire(peer.connect(PREFIX + code, { reliable: true })));
  }

  // A host's room only exists once the matchmaking service has registered it.
  if (role === 'host') {
    await new Promise((resolve) => {
      peer.on('open', resolve);
      peer.on('error', resolve);
    });
  }

  // Tell the other side right away when this tab goes away.
  const onHide = () => conn?.close();
  window.addEventListener('pagehide', onHide);

  return {
    send(msg) { if (conn?.open) conn.send(msg); },
    close() {
      closed = true;
      window.removeEventListener('pagehide', onHide);
      peer.destroy();
    },
  };
}

function openLocalRoom(role, code, handlers) {
  const bc = new BroadcastChannel(PREFIX + code);
  let open = false;
  let closed = false;
  bc.onmessage = ({ data }) => {
    if (closed) return;
    if (data.sys === 'hello' && role === 'host' && !open) {
      open = true;
      bc.postMessage({ sys: 'welcome' });
      handlers.onOpen();
    } else if (data.sys === 'welcome' && role === 'guest' && !open) {
      open = true;
      handlers.onOpen();
    } else if (data.sys === 'bye') {
      if (open) handlers.onClose();
      open = false;
    } else if (data.msg && open) {
      handlers.onMessage(data.msg);
    }
  };
  if (role === 'guest') {
    bc.postMessage({ sys: 'hello' });
    setTimeout(() => {
      if (!open && !closed) handlers.onError('No game found with that code. Check it and try again.');
    }, 1500);
  }
  const bye = () => bc.postMessage({ sys: 'bye' });
  window.addEventListener('pagehide', bye);
  return Promise.resolve({
    send(msg) { if (open) bc.postMessage({ msg }); },
    close() {
      closed = true;
      window.removeEventListener('pagehide', bye);
      bye();
      bc.close();
    },
  });
}

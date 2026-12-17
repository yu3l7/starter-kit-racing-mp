// Online multiplayer client: WebSocket room connection, state relay,
// lobby UI, invite links and in-room HUD.

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const STORAGE_NAME = 'racing.name';
const MODEL_COLORS = {
	'vehicle-truck-yellow': '#ffd23f',
	'vehicle-truck-green': '#5af168',
	'vehicle-truck-purple': '#b07cff',
	'vehicle-truck-red': '#ff6e6e',
};

function el( tag, props = {}, children = [] ) {

	const node = document.createElement( tag );
	for ( const [ k, v ] of Object.entries( props ) ) {

		if ( k === 'text' ) node.textContent = v;
		else if ( k === 'style' ) node.style.cssText = v;
		else if ( k.startsWith( 'on' ) ) node.addEventListener( k.slice( 2 ).toLowerCase(), v );
		else node.setAttribute( k, v );

	}

	for ( const c of children ) if ( c ) node.appendChild( c );
	return node;

}

function formatTime( t ) {

	if ( t === null || t === undefined ) return '—';
	const m = Math.floor( t / 60 );
	const s = t - m * 60;
	return `${ m }:${ s.toFixed( 2 ).padStart( 5, '0' ) }`;

}

function randomRoomCode() {

	let code = '';
	for ( let i = 0; i < 4; i ++ ) code += ROOM_ALPHABET[ Math.floor( Math.random() * ROOM_ALPHABET.length ) ];
	return code;

}

function wsUrl() {

	const server = new URLSearchParams( window.location.search ).get( 'server' );
	if ( server ) {

		if ( /^wss?:\/\//.test( server ) ) return server;
		const proto = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
		return proto + server + '/ws';

	}

	const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
	return proto + '//' + window.location.host + '/ws';

}

function buildUrl( params ) {

	const p = new URLSearchParams( window.location.search );
	for ( const [ k, v ] of Object.entries( params ) ) {

		if ( v === null || v === undefined || v === '' ) p.delete( k );
		else p.set( k, v );

	}

	const qs = p.toString();
	return window.location.pathname + ( qs ? '?' + qs : '' );

}

const CSS = `
	#mp-hud {
		position: absolute; top: 56px; right: 12px; width: 210px;
		color: #fff; font: 500 12px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		background: rgba(12,14,20,0.72); border: 1px solid rgba(255,255,255,0.12);
		border-radius: 12px; padding: 10px 12px; z-index: 15;
		backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
		box-shadow: 0 8px 24px rgba(0,0,0,0.25); user-select: none;
	}
	#mp-hud .title { font-weight: 700; letter-spacing: 0.08em; font-size: 10px; opacity: 0.65; }
	#mp-hud .code { font-size: 18px; font-weight: 800; letter-spacing: 0.14em; font-variant-numeric: tabular-nums; margin-bottom: 6px; }
	#mp-hud .status { width: 8px; height: 8px; border-radius: 50%; background: #5af168; display: inline-block; margin-right: 5px; }
	#mp-hud .status.off { background: #ff6e6e; }
	#mp-hud button {
		font: inherit; color: #fff; background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.14);
		border-radius: 8px; padding: 5px 8px; cursor: pointer; transition: background 0.15s; width: 100%;
	}
	#mp-hud button:hover { background: rgba(255,255,255,0.22); }
	#mp-hud .players { display: flex; flex-direction: column; gap: 3px; margin: 6px 0 8px; }
	#mp-hud .player { display: flex; align-items: center; gap: 6px; }
	#mp-hud .dot { width: 8px; height: 8px; border-radius: 2px; flex: none; }
	#mp-hud .pname { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	#mp-hud .ptime { font-variant-numeric: tabular-nums; opacity: 0.85; }
	#mp-hud .you { opacity: 0.55; font-size: 10px; margin-left: 4px; }
	#mp-hud .foot { display: flex; flex-direction: column; gap: 6px; }
	#mp-hud .hint { opacity: 0.55; font-size: 10px; margin-top: 7px; }

	#mp-button {
		position: absolute; left: 12px; bottom: 12px; z-index: 20;
		color: #1f2430; font: 600 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		background: rgba(255,255,255,0.92); border: 1px solid rgba(0,0,0,0.06);
		padding: 9px 16px; border-radius: 999px; cursor: pointer;
		box-shadow: 0 4px 14px rgba(0,0,0,0.18); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
		transition: background 0.15s;
	}
	#mp-button:hover { background: #fff; }

	#mp-modal-backdrop { position: fixed; inset: 0; z-index: 40; background: rgba(0,0,0,0.45); display: flex; align-items: center; justify-content: center; }
	#mp-modal {
		width: min(360px, calc(100vw - 32px)); background: #fff; color: #1f2430; border-radius: 16px;
		padding: 20px; font: 400 14px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		box-shadow: 0 20px 60px rgba(0,0,0,0.35);
	}
	#mp-modal h2 { margin: 0 0 4px; font-size: 18px; }
	#mp-modal p { margin: 0 0 14px; color: #5a6070; font-size: 13px; }
	#mp-modal label { display: block; font-size: 12px; font-weight: 600; color: #5a6070; margin-bottom: 10px; }
	#mp-modal input {
		display: block; width: 100%; box-sizing: border-box; margin-top: 4px; padding: 9px 10px;
		border: 1px solid #d5d9e2; border-radius: 9px; font: inherit; color: #1f2430; background: #fff; outline: none;
	}
	#mp-modal input#mp-room { text-transform: uppercase; letter-spacing: 0.14em; font-weight: 700; }
	#mp-modal input:focus { border-color: #7c8cff; box-shadow: 0 0 0 3px rgba(124,140,255,0.18); }
	#mp-modal .buttons { display: flex; gap: 8px; margin-top: 4px; }
	#mp-modal button {
		flex: 1; font: 600 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; padding: 10px 12px;
		border-radius: 10px; border: 1px solid #d5d9e2; background: #fff; color: #1f2430; cursor: pointer;
	}
	#mp-modal button.primary { background: #1f2430; border-color: #1f2430; color: #fff; }
	#mp-modal .error { color: #d64545; font-size: 12px; min-height: 16px; margin: 8px 0 0; }

	#mp-toasts { position: absolute; top: 54px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; gap: 6px; align-items: center; pointer-events: none; z-index: 30; }
	.mp-toast {
		color: #fff; font: 600 13px/1.3 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		background: rgba(12,14,20,0.82); padding: 8px 14px; border-radius: 999px;
		box-shadow: 0 6px 20px rgba(0,0,0,0.25); animation: mp-toast-in 0.2s ease-out;
		transition: opacity 0.4s; white-space: nowrap;
	}
	@keyframes mp-toast-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
`;

function ensureStyle() {

	if ( document.getElementById( 'mp-style' ) ) return;
	document.head.appendChild( el( 'style', { id: 'mp-style', text: CSS } ) );

}

export class Net {

	// ── Static helpers ───────────────────────────────────

	static getName() {

		try {

			// Optional ?name= override (handy for invite links and tests).
			const urlName = new URLSearchParams( window.location.search ).get( 'name' );
			if ( urlName ) return urlName.trim().slice( 0, 16 ) || 'Player';

			const saved = localStorage.getItem( STORAGE_NAME );
			if ( saved ) return saved;

		} catch {}

		return 'Player' + String( Math.floor( Math.random() * 90 ) + 10 );

	}

	static setName( name ) {

		try { localStorage.setItem( STORAGE_NAME, name ); } catch {}

	}

	static makeInviteLink( room, map ) {

		const p = new URLSearchParams();
		p.set( 'room', room );
		if ( map ) p.set( 'map', map );
		const server = new URLSearchParams( window.location.search ).get( 'server' );
		if ( server ) p.set( 'server', server );
		return window.location.origin + window.location.pathname + '?' + p.toString();

	}

	static toast( text ) {

		ensureStyle();

		let container = document.getElementById( 'mp-toasts' );
		if ( ! container ) {

			container = el( 'div', { id: 'mp-toasts' } );
			document.body.appendChild( container );

		}

		const t = el( 'div', { class: 'mp-toast', text } );
		container.appendChild( t );
		setTimeout( () => {

			t.style.opacity = '0';
			setTimeout( () => t.remove(), 450 );

		}, 2600 );

	}

	// Offline lobby button + "Play online" modal.
	static mountLobby( mapParam, notice ) {

		ensureStyle();
		if ( notice ) Net.toast( notice );
		if ( document.getElementById( 'mp-button' ) ) return;

		const openModal = () => {

			if ( document.getElementById( 'mp-modal-backdrop' ) ) return;

			const nameInput = el( 'input', { id: 'mp-name', type: 'text', maxlength: '16', value: Net.getName(), autocomplete: 'off' } );
			const roomInput = el( 'input', { id: 'mp-room', type: 'text', maxlength: '4', placeholder: 'blank = new room', autocomplete: 'off' } );
			const errorEl = el( 'p', { class: 'error' } );

			const backdrop = el( 'div', {
				id: 'mp-modal-backdrop',
				onClick: ( e ) => { if ( e.target === backdrop ) backdrop.remove(); },
			}, [
				el( 'div', { id: 'mp-modal' }, [
					el( 'h2', { text: 'Play online' } ),
					el( 'p', { text: 'Race ghost cars with friends on the same track. Up to 8 players per room.' } ),
					el( 'label', {}, [ document.createTextNode( 'Your name' ), nameInput ] ),
					el( 'label', {}, [ document.createTextNode( 'Room code' ), roomInput ] ),
					el( 'div', { class: 'buttons' }, [
						el( 'button', { class: 'primary', text: 'Create room', onClick: () => go( 'create' ) } ),
						el( 'button', { text: 'Join room', onClick: () => go( 'join' ) } ),
					] ),
					errorEl,
				] ),
			] );

			const go = ( mode ) => {

				const name = nameInput.value.trim().slice( 0, 16 ) || Net.getName();
				Net.setName( name );

				let code = roomInput.value.trim().toUpperCase();

				if ( mode === 'create' ) {

					if ( code && ! /^[A-Z0-9]{4}$/.test( code ) ) {

						errorEl.textContent = 'Room codes are 4 letters/digits.';
						return;

					}

					code = code || randomRoomCode();

				} else if ( ! /^[A-Z0-9]{4}$/.test( code ) ) {

					errorEl.textContent = 'Enter a 4-character room code to join.';
					return;

				}

				window.location.href = buildUrl( { room: code, map: mapParam || null } );

			};

			roomInput.addEventListener( 'keydown', ( e ) => {

				if ( e.key === 'Enter' ) go( roomInput.value.trim() ? 'join' : 'create' );

			} );
			nameInput.addEventListener( 'keydown', ( e ) => {

				if ( e.key === 'Enter' ) roomInput.focus();

			} );

			document.body.appendChild( backdrop );
			nameInput.focus();
			nameInput.select();

		};

		document.body.appendChild( el( 'button', { id: 'mp-button', text: 'Play online', onClick: openModal } ) );

	}

	// ── Connection ───────────────────────────────────────

	static connect( { room, name, map, timeout = 5000 } ) {

		return new Promise( ( resolve ) => {

			let settled = false;
			let ws;
			let net = null;

			const finish = ( result ) => {

				if ( settled ) return;
				settled = true;
				clearTimeout( timer );
				if ( result.error && ws ) {

					try { ws.close(); } catch {}

				}

				resolve( result );

			};

			const timer = setTimeout( () => finish( { error: 'Connection timed out' } ), timeout );

			try {

				ws = new WebSocket( wsUrl() );

			} catch {

				finish( { error: 'Multiplayer server unavailable' } );
				return;

			}

			ws.onopen = () => {

				ws.send( JSON.stringify( { t: 'join', room, name, map: map || null } ) );

			};

			ws.onerror = () => finish( { error: 'Could not reach the multiplayer server' } );

			ws.onclose = () => {

				if ( ! settled ) finish( { error: 'Could not reach the multiplayer server' } );
				else if ( net ) net._handleClose();

			};

			ws.onmessage = ( ev ) => {

				let msg;
				try { msg = JSON.parse( ev.data ); } catch { return; }

				if ( ! settled ) {

					if ( msg.t === 'error' ) {

						finish( { error: msg.message || 'Could not join room' } );
						return;

					}

					if ( msg.t !== 'welcome' ) return;

					const serverMap = msg.map || null;

					if ( serverMap !== ( map || null ) ) {

						// The room already exists with a different track: reload on the room's map.
						window.location.replace( buildUrl( { room: msg.room, map: serverMap } ) );
						finish( { reloaded: true } );
						return;

					}

					net = new Net( ws, msg );
					finish( { net, welcome: msg } );
					return;

				}

				net._handleMessage( msg );

			};

		} );

	}

	constructor( ws, welcome ) {

		this.ws = ws;
		this.id = welcome.id;
		this.room = welcome.room;
		this.map = welcome.map || null;
		this.players = new Map( welcome.players.map( ( p ) => [ p.id, p ] ) );
		this.laps = welcome.laps || [];
		this.handlers = {};
		this.closed = false;
		this.hud = null;

		this.ws.onmessage = ( ev ) => {

			let msg;
			try { msg = JSON.parse( ev.data ); } catch { return; }
			this._handleMessage( msg );

		};

		this.ws.onerror = () => {};

	}

	_handleClose() {

		if ( this.closed ) return;
		this.closed = true;
		this._updateStatus();
		if ( ! this.leaving ) Net.toast( 'Disconnected from room' );
		this._emit( 'close' );

	}

	on( event, cb ) {

		( this.handlers[ event ] ||= [] ).push( cb );

	}

	_emit( event, payload ) {

		for ( const cb of this.handlers[ event ] || [] ) {

			try { cb( payload ); } catch ( e ) { console.error( e ); }

		}

	}

	_handleMessage( msg ) {

		switch ( msg.t ) {

			case 'state':
				this._emit( 'state', msg );
				break;

			case 'playerJoined':
				this.players.set( msg.player.id, msg.player );
				this._renderPlayers();
				this._emit( 'playerJoined', msg.player );
				break;

			case 'playerLeft':
				this.players.delete( msg.id );
				this._renderPlayers();
				this._emit( 'playerLeft', msg.id );
				break;

			case 'lapDone':
				this._emit( 'lapDone', msg );
				break;

			case 'laps':
				this.laps = msg.laps || [];
				this._renderPlayers();
				this._emit( 'laps', this.laps );
				break;

		}

	}

	// ── Sending ──────────────────────────────────────────

	sendState( state ) {

		if ( this.closed || this.ws.readyState !== 1 ) return;
		this.ws.send( JSON.stringify( { t: 'state', ...state } ) );

	}

	sendLap( time, lap ) {

		if ( this.closed || this.ws.readyState !== 1 ) return;
		this.ws.send( JSON.stringify( { t: 'lap', time, lap } ) );

	}

	// Explicit leave so the room is updated immediately (proxies such as
	// Render's can delay TCP close propagation by ~10 s).
	leave() {

		if ( this.leaving || this.closed || this.ws.readyState !== 1 ) return;
		this.leaving = true;

		try { this.ws.send( JSON.stringify( { t: 'leave' } ) ); } catch {}

		this.ws.close();

	}

	close() {

		this.leave();

	}

	// ── In-room HUD ──────────────────────────────────────

	initHUD() {

		if ( this.hud ) return;

		ensureStyle();

		const playerList = el( 'div', { class: 'players' } );
		const statusEl = el( 'span', { class: 'status' } );

		const copyBtn = el( 'button', {
			text: 'Copy invite link',
			onClick: async () => {

				const link = Net.makeInviteLink( this.room, this.map );
				try {

					await navigator.clipboard.writeText( link );
					Net.toast( 'Invite link copied' );

				} catch {

					window.prompt( 'Copy this invite link:', link );

				}

			},
		} );

		const leaveBtn = el( 'button', {
			text: 'Leave room',
			onClick: () => {

				this.leave();
				window.location.href = buildUrl( { room: null } );

			},
		} );

		window.addEventListener( 'pagehide', () => this.leave() );

		const hud = el( 'div', { id: 'mp-hud' }, [
			el( 'div', { class: 'title', text: 'ROOM' } ),
			el( 'div', { class: 'code', text: this.room } ),
			playerList,
			el( 'div', { class: 'foot' }, [ copyBtn, leaveBtn ] ),
			el( 'div', { class: 'hint' }, [ statusEl, el( 'span', { text: 'Ghost cars online' } ) ] ),
		] );

		document.body.appendChild( hud );
		this.hud = { el: hud, playerList, statusEl };
		this._updateStatus();
		this._renderPlayers();

	}

	_updateStatus() {

		if ( ! this.hud ) return;
		this.hud.statusEl.className = 'status' + ( this.closed ? ' off' : '' );

	}

	_renderPlayers() {

		if ( ! this.hud ) return;

		const best = new Map( this.laps.map( ( l ) => [ l.id, l.time ] ) );
		const rows = [];

		for ( const p of this.players.values() ) {

			const isMe = p.id === this.id;
			const color = MODEL_COLORS[ p.model ] || '#fff';

			rows.push( el( 'div', { class: 'player' }, [
				el( 'span', { class: 'dot', style: `background:${ color }` } ),
				el( 'span', { class: 'pname' }, [
					document.createTextNode( p.name ),
					isMe ? el( 'span', { class: 'you', text: 'you' } ) : null,
				] ),
				el( 'span', { class: 'ptime', text: formatTime( best.get( p.id ) ) } ),
			] ) );

		}

		this.hud.playerList.replaceChildren( ...rows );

	}

}

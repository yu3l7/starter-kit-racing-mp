// Starter Kit Racing — static file server + WebSocket multiplayer relay.
// Run: node server/server.js   (or: npm start)
// Serves the game on http://localhost:8080 and relays room traffic on /ws.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname( fileURLToPath( import.meta.url ) );
const ROOT = path.resolve( __dirname, '..' );
const PORT = Number( process.env.PORT || 8080 );

const MODELS = [ 'vehicle-truck-yellow', 'vehicle-truck-green', 'vehicle-truck-purple', 'vehicle-truck-red' ];
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 8;

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.svg': 'image/svg+xml',
	'.glb': 'model/gltf-binary',
	'.ogg': 'audio/ogg',
	'.wav': 'audio/wav',
	'.txt': 'text/plain; charset=utf-8',
	'.md': 'text/plain; charset=utf-8',
};

// ─── HTTP static server ───────────────────────────────────

const server = http.createServer( ( req, res ) => {

	if ( req.method !== 'GET' && req.method !== 'HEAD' ) {

		res.writeHead( 405 );
		res.end( 'Method Not Allowed' );
		return;

	}

	let pathname;

	try {

		pathname = decodeURIComponent( new URL( req.url, 'http://localhost' ).pathname );

	} catch {

		res.writeHead( 400 );
		res.end( 'Bad Request' );
		return;

	}

	if ( pathname === '/' ) pathname = '/index.html';

	const filePath = path.resolve( ROOT, '.' + pathname );

	if ( ! filePath.startsWith( ROOT + path.sep ) && filePath !== ROOT ) {

		res.writeHead( 403 );
		res.end( 'Forbidden' );
		return;

	}

	fs.stat( filePath, ( err, stat ) => {

		if ( err || ! stat.isFile() ) {

			res.writeHead( 404, { 'Content-Type': 'text/plain' } );
			res.end( 'Not Found' );
			return;

		}

		const ext = path.extname( filePath ).toLowerCase();
		const type = MIME[ ext ] || 'application/octet-stream';
		const isCode = ext === '.html' || ext === '.js' || ext === '.json';

		res.writeHead( 200, {
			'Content-Type': type,
			'Content-Length': stat.size,
			'Cache-Control': isCode ? 'no-cache' : 'public, max-age=3600',
		} );

		if ( req.method === 'HEAD' ) {

			res.end();
			return;

		}

		fs.createReadStream( filePath ).pipe( res );

	} );

} );

// ─── Rooms ────────────────────────────────────────────────

const rooms = new Map(); // code -> room
let nextPlayerId = 1;

function makeRoomCode() {

	for ( let attempt = 0; attempt < 1000; attempt ++ ) {

		let code = '';
		for ( let i = 0; i < 4; i ++ ) code += ROOM_ALPHABET[ Math.floor( Math.random() * ROOM_ALPHABET.length ) ];
		if ( ! rooms.has( code ) ) return code;

	}

	throw new Error( 'No room codes left' );

}

function sanitizeMap( map ) {

	if ( typeof map !== 'string' || map.length === 0 ) return null;
	if ( map.length > 4096 || ! /^[A-Za-z0-9_-]+$/.test( map ) ) return null;
	return map;

}

function sanitizeName( name ) {

	let s = typeof name === 'string' ? name.trim() : '';
	s = s.replace( /[\u0000-\u001f<>]/g, '' ).slice( 0, 16 );
	return s || 'Player';

}

function num( v, fallback = 0, min = - 1e4, max = 1e4 ) {

	return typeof v === 'number' && Number.isFinite( v ) ? Math.min( max, Math.max( min, v ) ) : fallback;

}

function vec( v, len, min, max ) {

	if ( ! Array.isArray( v ) || v.length !== len ) return null;
	const out = new Array( len );
	for ( let i = 0; i < len; i ++ ) out[ i ] = num( v[ i ], 0, min, max );
	return out;

}

function sortedLaps( room ) {

	return [ ...room.laps.values() ]
		.sort( ( a, b ) => a.time - b.time )
		.slice( 0, 10 );

}

function send( ws, msg ) {

	if ( ws.readyState === 1 ) ws.send( JSON.stringify( msg ) );

}

function broadcast( room, msg, exceptId = null ) {

	const data = JSON.stringify( msg );
	for ( const p of room.players.values() ) {

		if ( p.id === exceptId ) continue;
		if ( p.ws.readyState === 1 ) p.ws.send( data );

	}

}

function publicPlayer( p ) {

	return { id: p.id, name: p.name, model: p.model, slot: p.slot };

}

function leaveRoom( player ) {

	const room = rooms.get( player.room );
	if ( ! room ) return;
	if ( room.players.get( player.id ) !== player ) return;

	room.players.delete( player.id );
	room.laps.delete( player.id );
	broadcast( room, { t: 'playerLeft', id: player.id } );
	broadcast( room, { t: 'laps', laps: sortedLaps( room ) } );

	if ( room.players.size === 0 ) rooms.delete( room.code );

	console.log( `[room ${ room.code }] ${ player.name } (#${ player.id }) left (${ room.players.size } online)` );

}

function handleJoin( ws, msg, state ) {

	if ( state.player ) return send( ws, { t: 'error', message: 'Already in a room' } );

	const roomCode = String( msg.room || '' ).toUpperCase().trim();
	if ( ! /^[A-Z0-9]{4}$/.test( roomCode ) ) return send( ws, { t: 'error', message: 'Invalid room code' } );

	const name = sanitizeName( msg.name );
	const requestedMap = sanitizeMap( msg.map );

	let room = rooms.get( roomCode );

	if ( ! room ) {

		room = {
			code: roomCode,
			map: requestedMap,
			players: new Map(),
			laps: new Map(),
			createdAt: Date.now(),
		};
		rooms.set( roomCode, room );

	}

	if ( room.players.size >= MAX_PLAYERS ) {

		return send( ws, { t: 'error', message: `Room ${ roomCode } is full` } );

	}

	// Smallest free slot determines model colour and grid position.
	const usedSlots = new Set( [ ...room.players.values() ].map( ( p ) => p.slot ) );
	let slot = 0;
	while ( usedSlots.has( slot ) ) slot ++;

	const player = {
		id: nextPlayerId ++,
		name,
		model: MODELS[ slot % MODELS.length ],
		slot,
		room: roomCode,
		ws,
		lastState: null,
		lastStateAt: 0,
		joinedAt: Date.now(),
	};

	room.players.set( player.id, player );
	state.player = player;

	send( ws, {
		t: 'welcome',
		id: player.id,
		room: room.code,
		map: room.map,
		players: [ ...room.players.values() ].map( publicPlayer ),
		states: [ ...room.players.values() ]
			.filter( ( p ) => p.id !== player.id && p.lastState )
			.map( ( p ) => ( { id: p.id, ...p.lastState } ) ),
		laps: sortedLaps( room ),
	} );

	broadcast( room, { t: 'playerJoined', player: publicPlayer( player ) }, player.id );

	console.log( `[room ${ room.code }] ${ player.name } (#${ player.id }, slot ${ slot }) joined (${ room.players.size } online)` );

}

function handleState( player, msg ) {

	const room = rooms.get( player.room );
	if ( ! room ) return;

	// Soft rate limit: ~30 updates / second per player.
	const now = Date.now();
	if ( now - player.lastStateAt < 28 ) return;

	const p = vec( msg.p, 3, - 1e4, 1e4 );
	const q = vec( msg.q, 4, - 1, 1 );
	if ( ! p || ! q ) return;

	const clean = {
		p,
		q,
		v: num( msg.v, 0, - 10, 10 ),
		a: num( msg.a, 0, - 100, 100 ),
		x: num( msg.x, 0, - 1, 1 ),
		d: num( msg.d, 0, 0, 100 ),
	};

	player.lastState = clean;
	player.lastStateAt = now;

	broadcast( room, { t: 'state', id: player.id, ...clean }, player.id );

}

function handleLap( player, msg ) {

	const room = rooms.get( player.room );
	if ( ! room ) return;

	const time = num( msg.time, 0, 0, 1e6 );
	const lap = Math.round( num( msg.lap, 0, 0, 1e6 ) );

	// Basic sanity checks for client-reported lap times.
	if ( time < 2 || time > 3600 ) return;

	const prev = room.laps.get( player.id );
	if ( prev && prev.time <= time ) return;

	const entry = { id: player.id, name: player.name, time, lap };
	room.laps.set( player.id, entry );

	const laps = sortedLaps( room );
	const isRoomBest = laps.length > 0 && laps[ 0 ].id === player.id;

	// Room-wide best is simply the fastest time everyone has reported.
	const bestTime = Math.min( ...laps.map( ( l ) => l.time ) );

	broadcast( room, { t: 'lapDone', id: player.id, name: player.name, time, lap, isRoomBest: time <= bestTime } );
	broadcast( room, { t: 'laps', laps } );

	console.log( `[room ${ room.code }] ${ player.name } lap ${ lap }: ${ time.toFixed( 2 ) }s` );

}

// ─── WebSocket server ─────────────────────────────────────

const wss = new WebSocketServer( { server, path: '/ws', maxPayload: 16 * 1024 } );

wss.on( 'connection', ( ws ) => {

	const state = { player: null };
	let alive = true;

	ws.on( 'pong', () => alive = true );

	const heartbeat = setInterval( () => {

		if ( ! alive ) {

			ws.terminate();
			return;

		}

		alive = false;
		try { ws.ping(); } catch {}

	}, 15000 );

	ws.on( 'message', ( data ) => {

		let msg;
		try {

			msg = JSON.parse( data.toString() );

		} catch {

			return;

		}

		if ( ! msg || typeof msg.t !== 'string' ) return;

		try {

			switch ( msg.t ) {

				case 'join':
					handleJoin( ws, msg, state );
					break;

				case 'state':
					if ( state.player ) handleState( state.player, msg );
					break;

				case 'lap':
					if ( state.player ) handleLap( state.player, msg );
					break;

				case 'leave':
					if ( state.player ) {

						leaveRoom( state.player );
						state.player = null;

					}

					ws.close();
					break;

				case 'ping':
					send( ws, { t: 'pong', c: msg.c } );
					break;

			}

		} catch ( err ) {

			console.error( 'Message handler error:', err );

		}

	} );

	ws.on( 'close', () => {

		clearInterval( heartbeat );
		if ( state.player ) leaveRoom( state.player );

	} );

	ws.on( 'error', () => {} );

} );

server.listen( PORT, () => {

	console.log( `Starter Kit Racing multiplayer server` );
	console.log( `  Play:    http://localhost:${ PORT }/` );
	console.log( `  Editor:  http://localhost:${ PORT }/editor.html` );
	console.log( `  Relay:   ws://localhost:${ PORT }/ws` );

} );

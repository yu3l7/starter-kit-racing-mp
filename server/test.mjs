// Protocol test for the multiplayer relay. Run the server first, then: node server/test.mjs
import WebSocket from 'ws';

const WS_URL = process.env.WS_URL || 'ws://127.0.0.1:8080/ws';
const HTTP_URL = process.env.HTTP_URL || 'http://127.0.0.1:8080';

let failures = 0;

function check( cond, label ) {

	if ( cond ) console.log( `  ok   ${ label }` );
	else {

		failures ++;
		console.error( `  FAIL ${ label }` );

	}

}

function connect() {

	return new Promise( ( resolve, reject ) => {

		const ws = new WebSocket( WS_URL );
		const queue = [];
		const waiters = [];

		ws.received = [];

		ws.on( 'message', ( data ) => {

			const msg = JSON.parse( data.toString() );
			ws.received.push( msg );
			const idx = waiters.findIndex( ( w ) => w.pred( msg ) );

			if ( idx >= 0 ) {

				const w = waiters.splice( idx, 1 )[ 0 ];
				clearTimeout( w.timer );
				w.resolve( msg );

			} else queue.push( msg );

		} );

		ws.waitFor = ( pred, timeout = 2000 ) => {

			const idx = queue.findIndex( pred );
			if ( idx >= 0 ) return Promise.resolve( queue.splice( idx, 1 )[ 0 ] );

			return new Promise( ( res, rej ) => {

				const w = { pred, resolve: res, timer: setTimeout( () => {

					waiters.splice( waiters.indexOf( w ), 1 );
					rej( new Error( 'timeout waiting for message' ) );

				}, timeout ) };
				waiters.push( w );

			} );

		};

		ws.sendJson = ( obj ) => ws.send( JSON.stringify( obj ) );

		ws.on( 'open', () => resolve( ws ) );
		ws.on( 'error', reject );

	} );

}

const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

async function main() {

	console.log( 'HTTP static serving' );
	const index = await fetch( HTTP_URL + '/' );
	check( index.status === 200 && ( await index.text() ).includes( 'Racing' ), 'GET / serves index.html' );
	const mainJs = await fetch( HTTP_URL + '/js/main.js' );
	check( mainJs.status === 200, 'GET /js/main.js' );
	const glb = await fetch( HTTP_URL + '/models/track-straight.glb' );
	check( glb.status === 200 && glb.headers.get( 'content-type' ) === 'model/gltf-binary', 'GET glb model' );
	const missing = await fetch( HTTP_URL + '/nope.txt' );
	check( missing.status === 404, '404 for missing file' );

	console.log( 'Room creation + joining' );
	const room = 'T' + Math.random().toString( 36 ).slice( 2, 5 ).toUpperCase();

	// Invalid room code
	const bad = await connect();
	bad.sendJson( { t: 'join', room: 'X', name: 'Bad' } );
	const badErr = await bad.waitFor( ( m ) => m.t === 'error' );
	check( /Invalid room code/.test( badErr.message ), 'rejects invalid room code' );
	bad.close();

	// Alice creates the room on the default track
	const alice = await connect();
	alice.sendJson( { t: 'join', room, name: 'Alice', map: null } );
	const aWelcome = await alice.waitFor( ( m ) => m.t === 'welcome' );
	check( aWelcome.room === room && aWelcome.map === null, 'Alice welcome: room + default map' );
	check( aWelcome.players.length === 1 && aWelcome.players[ 0 ].slot === 0, 'Alice is slot 0' );
	check( aWelcome.players[ 0 ].model === 'vehicle-truck-yellow', 'Alice gets yellow truck' );

	// Bob joins the same room
	const bob = await connect();
	bob.sendJson( { t: 'join', room, name: 'Bob', map: null } );
	const bWelcome = await bob.waitFor( ( m ) => m.t === 'welcome' );
	check( bWelcome.players.length === 2 && bWelcome.players[ 1 ].slot === 1, 'Bob is slot 1' );
	check( bWelcome.players[ 1 ].model === 'vehicle-truck-green', 'Bob gets green truck' );
	const aSeesBob = await alice.waitFor( ( m ) => m.t === 'playerJoined' && m.player.id === bWelcome.id );
	check( aSeesBob.player.name === 'Bob', 'Alice sees Bob join' );

	console.log( 'State relay' );
	bob.sendJson( { t: 'state', p: [ 1.5, 0.5, 2.25 ], q: [ 0, 0, 0, 1 ], v: 1.2, a: 0.4, x: - 0.5, d: 0.2 } );
	const relayed = await alice.waitFor( ( m ) => m.t === 'state' && m.id === bWelcome.id );
	check( relayed.p[ 0 ] === 1.5 && relayed.v === 1.2 && relayed.x === - 0.5, 'Alice receives Bob state' );

	await sleep( 60 );
	bob.sendJson( { t: 'state', p: [ 99, 0.5, 99 ], v: 999, q: [ 0, 0, 0, 1 ] } );
	const clamped = await alice.waitFor( ( m ) => m.t === 'state' && m.id === bWelcome.id && m.v === 10 );
	check( clamped.v === 10, 'state values are clamped (v<=10)' );
	check( ! bob.received.some( ( m ) => m.t === 'state' ), 'sender does not receive own state' );

	console.log( 'Late joiner' );
	const carol = await connect();
	carol.sendJson( { t: 'join', room, name: '<b>Carol</b>', map: null } );
	const cWelcome = await carol.waitFor( ( m ) => m.t === 'welcome' );
	check( cWelcome.players[ 2 ].name === 'bCarol/b', 'name is sanitized' );
	check( cWelcome.states.length === 1 && cWelcome.states[ 0 ].id === bWelcome.id, 'late joiner gets existing state' );
	check( cWelcome.players[ 2 ].model === 'vehicle-truck-purple', 'Carol gets purple truck' );

	console.log( 'Laps' );
	alice.sendJson( { t: 'lap', time: 42.5, lap: 1 } );
	const lapA = await bob.waitFor( ( m ) => m.t === 'lapDone' && m.name === 'Alice' );
	check( lapA.time === 42.5 && lapA.isRoomBest === true, 'Alice lap broadcast as room best' );
	const laps1 = await bob.waitFor( ( m ) => m.t === 'laps' );
	check( laps1.laps[ 0 ].name === 'Alice', 'leaderboard has Alice first' );

	bob.sendJson( { t: 'lap', time: 41.2, lap: 2 } );
	const lapB = await alice.waitFor( ( m ) => m.t === 'lapDone' && m.name === 'Bob' );
	check( lapB.isRoomBest === true, 'Bob faster lap is new room best' );
	const laps2 = await alice.waitFor( ( m ) => m.t === 'laps' && m.laps.length === 2 && m.laps[ 0 ].name === 'Bob' && m.laps[ 1 ].name === 'Alice' );
	check( laps2.laps[ 0 ].name === 'Bob' && laps2.laps[ 1 ].name === 'Alice', 'leaderboard sorted by time' );

	alice.sendJson( { t: 'lap', time: 0.1, lap: 1 } );
	bob.sendJson( { t: 'lap', time: 50, lap: 1 } );
	await sleep( 150 );
	check( ! alice.received.some( ( m ) => m.t === 'lapDone' && m.time === 0.1 ), 'impossibly fast lap ignored' );
	check( ! bob.received.some( ( m ) => m.t === 'lapDone' && m.name === 'Bob' && m.time === 50 ), 'slower lap does not overwrite best' );

	console.log( 'Leaving' );
	bob.sendJson( { t: 'leave' } );
	bob.close();
	const left = await alice.waitFor( ( m ) => m.t === 'playerLeft' );
	check( left.id === bWelcome.id, 'Alice sees Bob leave' );
	const laps3 = await alice.waitFor( ( m ) => m.t === 'laps' && m.laps.length === 1 );
	check( laps3.laps[ 0 ].name === 'Alice', 'leaderboard drops departed player' );

	alice.close();
	carol.close();

	console.log( 'Room with custom map' );
	const room2 = 'M' + Math.random().toString( 36 ).slice( 2, 5 ).toUpperCase();
	const dave = await connect();
	dave.sendJson( { t: 'join', room: room2, name: 'Dave', map: 'AbCd_123-xyz' } );
	const dWelcome = await dave.waitFor( ( m ) => m.t === 'welcome' );
	check( dWelcome.map === 'AbCd_123-xyz', 'room stores custom map string' );
	const eve = await connect();
	eve.sendJson( { t: 'join', room: room2, name: 'Eve', map: null } );
	const eWelcome = await eve.waitFor( ( m ) => m.t === 'welcome' );
	check( eWelcome.map === 'AbCd_123-xyz', 'existing room keeps its map for joiners' );
	dave.close();
	eve.close();

	await sleep( 100 );
	console.log( failures === 0 ? '\nALL TESTS PASSED' : `\n${ failures } TEST(S) FAILED` );
	process.exit( failures === 0 ? 0 : 1 );

}

main().catch( ( err ) => {

	console.error( err );
	process.exit( 1 );

} );

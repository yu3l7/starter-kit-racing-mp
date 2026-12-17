// End-to-end browser test: launches headless Chrome, opens two isolated
// browser contexts (Alice + Bob) in the same room, drives Bob's car and checks
// that Alice renders/updates Bob's remote car. Run the server first, then:
//   node server/browser-test.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const GAME_URL = process.env.GAME_URL || 'http://127.0.0.1:8080';
const DEBUG_PORT = 9333;
const OUT_DIR = process.env.OUT_DIR || os.tmpdir();

let failures = 0;
const check = ( cond, label, extra = '' ) => {

	if ( cond ) console.log( `  ok   ${ label }${ extra ? ' — ' + extra : '' }` );
	else {

		failures ++;
		console.error( `  FAIL ${ label }${ extra ? ' — ' + extra : '' }` );

	}

};

const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );

class CDP {

	constructor( wsUrl ) {

		this.ws = new WebSocket( wsUrl );
		this.id = 0;
		this.pending = new Map();
		this.events = [];

		this.ready = new Promise( ( res, rej ) => {

			this.ws.addEventListener( 'open', () => res() );
			this.ws.addEventListener( 'error', ( e ) => rej( new Error( 'CDP socket error' ) ) );

		} );

		this.ws.addEventListener( 'message', ( ev ) => {

			const msg = JSON.parse( ev.data );
			if ( msg.id && this.pending.has( msg.id ) ) {

				const { resolve, reject } = this.pending.get( msg.id );
				this.pending.delete( msg.id );
				if ( msg.error ) reject( new Error( msg.error.message ) );
				else resolve( msg.result );

			} else if ( msg.method ) this.events.push( msg );

		} );

	}

	send( method, params = {} ) {

		const id = ++ this.id;
		this.ws.send( JSON.stringify( { id, method, params } ) );
		return new Promise( ( resolve, reject ) => this.pending.set( id, { resolve, reject } ) );

	}

	async eval( expression ) {

		const res = await this.send( 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true } );
		if ( res.exceptionDetails ) throw new Error( res.exceptionDetails.text + ' ' + ( res.exceptionDetails.exception?.description || '' ) );
		return res.result.value;

	}

	async waitFor( expression, timeout = 15000, interval = 150 ) {

		const start = Date.now();
		while ( Date.now() - start < timeout ) {

			try {

				if ( await this.eval( expression ) ) return true;

			} catch {}

			await sleep( interval );

		}

		return false;

	}

	errors() {

		const out = [];
		for ( const m of this.events ) {

			if ( m.method === 'Runtime.exceptionThrown' ) out.push( 'EXCEPTION: ' + ( m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text ) );
			else if ( m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error' ) out.push( 'CONSOLE ERROR: ' + m.params.args.map( ( a ) => a.value || a.description || '' ).join( ' ' ) );
			else if ( m.method === 'Log.entryAdded' && m.params.entry.level === 'error' ) out.push( 'LOG ERROR: ' + m.params.entry.text + ' ' + ( m.params.entry.url || '' ) );

		}

		return out;

	}

	close() {

		try { this.ws.close(); } catch {}

	}

}

async function openPage( browser, contextId, url ) {

	const { targetId } = await browser.send( 'Target.createTarget', { url: 'about:blank', browserContextId: contextId } );
	const list = await ( await fetch( `http://127.0.0.1:${ DEBUG_PORT }/json/list` ) ).json();
	const target = list.find( ( t ) => t.id === targetId );
	const page = new CDP( target.webSocketDebuggerUrl );
	await page.ready;
	await page.send( 'Runtime.enable' );
	await page.send( 'Page.enable' );
	await page.send( 'Log.enable' );
	await page.send( 'Emulation.setFocusEmulationEnabled', { enabled: true } );
	await page.send( 'Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false } );
	await page.send( 'Page.navigate', { url } );
	return page;

}

async function screenshot( page, file ) {

	const res = await page.send( 'Page.captureScreenshot', { format: 'png' } );
	fs.writeFileSync( file, Buffer.from( res.data, 'base64' ) );
	return file;

}

async function main() {

	const userDir = fs.mkdtempSync( path.join( os.tmpdir(), 'racing-chrome-' ) );
	const chrome = spawn( CHROME, [
		'--headless=new',
		`--remote-debugging-port=${ DEBUG_PORT }`,
		`--user-data-dir=${ userDir }`,
		'--no-first-run',
		'--no-default-browser-check',
		'--hide-scrollbars',
		'--mute-audio',
		'--enable-unsafe-swiftshader',
		'--window-size=1280,800',
		'about:blank',
	], { stdio: 'ignore' } );

	let browser;

	try {

		let version = null;
		for ( let i = 0; i < 80; i ++ ) {

			try {

				version = await ( await fetch( `http://127.0.0.1:${ DEBUG_PORT }/json/version` ) ).json();

			} catch {}

			if ( version ) break;
			await sleep( 250 );

		}

		if ( ! version ) throw new Error( 'Chrome did not start' );

		browser = new CDP( version.webSocketDebuggerUrl );
		await browser.ready;

		const room = 'E' + Math.random().toString( 36 ).slice( 2, 5 ).toUpperCase();
		console.log( `Room ${ room }` );

		const ctxA = ( await browser.send( 'Target.createBrowserContext' ) ).browserContextId;
		const ctxB = ( await browser.send( 'Target.createBrowserContext' ) ).browserContextId;

		console.log( 'Alice joins (creates room)' );
		const alice = await openPage( browser, ctxA, `${ GAME_URL }/?room=${ room }&name=Alice` );
		const aliceReady = await alice.waitFor( `!!( window.__racing && window.__racing.net && document.querySelector( '#mp-hud' ) )` );
		check( aliceReady, 'game initialised and HUD mounted for Alice' );

		if ( ! aliceReady ) {

			console.error( 'Alice errors:', alice.errors() );
			console.error( 'page text:', await alice.eval( 'document.body.innerText.slice(0,300)' ) );

		}

		const aInfo = await alice.eval( `JSON.stringify( ( () => { const r = window.__racing; return { room: r.net.room, id: r.net.id, players: r.net.players.size, canvas: !!document.querySelector( 'canvas' ), hud: document.querySelector( '#mp-hud' )?.innerText, webgl: ( () => { try { return !!document.querySelector( 'canvas' ).getContext( 'webgl2' ); } catch { return false; } } )() }; } )() )` );
		const a = JSON.parse( aInfo );
		check( a.room === room && a.players === 1, 'Alice is in room alone', aInfo );
		check( a.canvas, 'canvas present' );

		console.log( 'Bob joins (second browser context)' );
		const bob = await openPage( browser, ctxB, `${ GAME_URL }/?room=${ room }&name=Bob` );
		const bobReady = await bob.waitFor( `!!( window.__racing && window.__racing.net && document.querySelector( '#mp-hud' ) )` );
		check( bobReady, 'game initialised and HUD mounted for Bob' );

		if ( ! bobReady ) console.error( 'Bob errors:', bob.errors() );

		const bInfo = JSON.parse( await bob.eval( `JSON.stringify( ( () => { const r = window.__racing; const me = r.net.players.get( r.net.id ); return { players: r.net.players.size, name: me.name, model: me.model, slot: me.slot }; } )() )` ) );
		check( bInfo.players === 2 && bInfo.name === 'Bob', 'Bob sees 2 players in room', JSON.stringify( bInfo ) );
		check( bInfo.model === 'vehicle-truck-green' && bInfo.slot === 1, 'Bob got green truck at slot 1', JSON.stringify( bInfo ) );

		const bobSpawn = JSON.parse( await bob.eval( `JSON.stringify( { x: window.__racing.vehicle.container.position.x, z: window.__racing.vehicle.container.position.z } )` ) );
		const aliceSpawn = JSON.parse( await alice.eval( `JSON.stringify( { x: window.__racing.vehicle.container.position.x, z: window.__racing.vehicle.container.position.z } )` ) );
		check( Math.hypot( bobSpawn.x - aliceSpawn.x, bobSpawn.z - aliceSpawn.z ) > 1, 'Bob and Alice spawn at different grid slots', JSON.stringify( { aliceSpawn, bobSpawn } ) );

		const aliceSeesBob = await alice.waitFor( `window.__racing.remoteCars.size === 1 && [ ...window.__racing.remoteCars.values() ][ 0 ].group.visible === true`, 5000 );
		check( aliceSeesBob, 'Alice created and shows Bob remote car' );

		console.log( 'Bob drives forward (KeyW)' );
		await bob.eval( `window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyW' } ) ); true` );
		await sleep( 1600 );
		await bob.eval( `window.dispatchEvent( new KeyboardEvent( 'keyup', { code: 'KeyW' } ) ); true` );
		const bobNow = JSON.parse( await bob.eval( `JSON.stringify( { x: window.__racing.vehicle.container.position.x, z: window.__racing.vehicle.container.position.z, v: window.__racing.vehicle.linearSpeed } )` ) );
		check( bobNow.z - bobSpawn.z > 0.5, 'Bob local car moved forward', JSON.stringify( { from: bobSpawn, to: bobNow } ) );

		await sleep( 250 );
		const remote = JSON.parse( await alice.eval( `JSON.stringify( ( () => { const c = [ ...window.__racing.remoteCars.values() ][ 0 ]; return { x: c.group.position.x, y: c.group.position.y, z: c.group.position.z, visible: c.group.visible, samples: c.samples.length, hud: document.querySelector( '#mp-hud' ).innerText }; } )() )` ) );
		check( remote.z - bobSpawn.z > 0.3, 'Alice sees Bob remote car move', JSON.stringify( remote ) );

		// Compare against Bob's position at the same moment (he may still be coasting).
		// Tolerance is generous: over the internet the eval round-trips add latency while
		// the local car keeps moving at up to ~8 units/s in headless Chrome.
		const bobCoast = JSON.parse( await bob.eval( `JSON.stringify( { x: window.__racing.vehicle.container.position.x, z: window.__racing.vehicle.container.position.z } )` ) );
		const dist = Math.hypot( remote.x - bobCoast.x, remote.z - bobCoast.z );
		check( dist < 6, 'remote car position tracks Bob (interp lag)', `distance=${ dist.toFixed( 2 ) }` );

		// HUD should list both players
		check( remote.hud.includes( 'Alice' ) && remote.hud.includes( 'Bob' ) && remote.hud.includes( room ), 'Alice HUD lists room code and both players' );

		const fileA = await screenshot( alice, path.join( OUT_DIR, 'racing-mp-alice.png' ) );
		const fileB = await screenshot( bob, path.join( OUT_DIR, 'racing-mp-bob.png' ) );
		console.log( `  screenshots: ${ fileA } , ${ fileB }` );

		console.log( 'Car-to-car collision' );
		const alicePos = JSON.parse( await alice.eval( `JSON.stringify( { x: window.__racing.vehicle.container.position.x, z: window.__racing.vehicle.container.position.z } )` ) );
		await alice.eval( `window.__racing.lastCarCollision = null; true` );
		await bob.eval( `(() => { const r = window.__racing; r.lastCarCollision = null; r.teleport( ${ alicePos.x }, ${ alicePos.z } - 1.7, 0 ); return true; })()` );
		await sleep( 500 ); // let Alice's remote proxy and Bob's own state settle
		await bob.eval( `window.dispatchEvent( new KeyboardEvent( 'keydown', { code: 'KeyW' } ) ); true` );
		await sleep( 2200 );
		await bob.eval( `window.dispatchEvent( new KeyboardEvent( 'keyup', { code: 'KeyW' } ) ); true` );
		await sleep( 350 );
		const bobCol = JSON.parse( await bob.eval( `JSON.stringify( window.__racing.lastCarCollision )` ) );
		const aliceCol = JSON.parse( await alice.eval( `JSON.stringify( window.__racing.lastCarCollision )` ) );
		check( !!( bobCol && bobCol.otherName === 'Alice' ), 'Bob collides with Alice (attacker side)', JSON.stringify( bobCol ) );
		check( !!( aliceCol && aliceCol.otherName === 'Bob' ), 'Alice collides with Bob (victim side)', JSON.stringify( aliceCol ) );

		const afterA = JSON.parse( await alice.eval( `JSON.stringify( { x: window.__racing.vehicle.container.position.x, z: window.__racing.vehicle.container.position.z } )` ) );
		const afterB = JSON.parse( await bob.eval( `JSON.stringify( { x: window.__racing.vehicle.container.position.x, z: window.__racing.vehicle.container.position.z } )` ) );
		const sep = Math.hypot( afterA.x - afterB.x, afterA.z - afterB.z );
		check( sep >= 0.8, 'cars do not pass through each other', `separation=${ sep.toFixed( 2 ) } alice=${ JSON.stringify( afterA ) } bob=${ JSON.stringify( afterB ) }` );
		check( afterA.z > afterB.z, 'Bob stays behind Alice at impact', `aliceZ=${ afterA.z.toFixed( 2 ) } bobZ=${ afterB.z.toFixed( 2 ) }` );
		check( afterA.z > alicePos.z - 0.05, 'Alice is not knocked backwards through the track', `from ${ alicePos.z.toFixed( 2 ) } to ${ afterA.z.toFixed( 2 ) }` );

		const fileA2 = await screenshot( alice, path.join( OUT_DIR, 'racing-mp-collision-alice.png' ) );
		const fileB2 = await screenshot( bob, path.join( OUT_DIR, 'racing-mp-collision-bob.png' ) );
		console.log( `  screenshots: ${ fileA2 } , ${ fileB2 }` );

		// Late joiner (Carol) sees 3 players and existing remote cars
		console.log( 'Carol joins late' );
		const ctxC = ( await browser.send( 'Target.createBrowserContext' ) ).browserContextId;
		const carol = await openPage( browser, ctxC, `${ GAME_URL }/?room=${ room }&name=Carol` );
		const carolReady = await carol.waitFor( `!!( window.__racing && window.__racing.net && document.querySelector( '#mp-hud' ) )` );
		check( carolReady, 'Carol initialised' );
		const carolSees = await carol.waitFor( `window.__racing.remoteCars.size === 2 && [ ...window.__racing.remoteCars.values() ].every( ( c ) => c.group.visible )`, 5000 );
		check( carolSees, 'Carol sees both existing cars' );

		const aliceSeesCarol = await alice.waitFor( `window.__racing.remoteCars.size === 2`, 4000 );
		check( aliceSeesCarol, 'Alice sees Carol join' );

		console.log( 'Offline lobby UI (no room param)' );
		const ctxD = ( await browser.send( 'Target.createBrowserContext' ) ).browserContextId;
		const lobby = await openPage( browser, ctxD, `${ GAME_URL }/` );
		const lobbyReady = await lobby.waitFor( `!!( window.__racing && document.querySelector( '#mp-button' ) )` );
		check( lobbyReady, 'offline page boots with Play online button' );
		await lobby.eval( `document.querySelector( '#mp-button' ).click(); true` );
		const modalOpen = await lobby.waitFor( `!!( document.querySelector( '#mp-modal' ) && document.querySelector( '#mp-name' ) && document.querySelector( '#mp-room' ) )` );
		check( modalOpen, 'Play online modal opens with name and room inputs' );
		await lobby.eval( `document.querySelector( '#mp-name' ).value = 'Dave'; document.querySelector( '#mp-modal button.primary' ).click(); true` );
		const inRoom = await lobby.waitFor( `!!( window.__racing && window.__racing.net && document.querySelector( '#mp-hud' ) )`, 8000 );
		check( inRoom, 'Create room button joins a fresh room' );
		const daveInfo = JSON.parse( await lobby.eval( `JSON.stringify( { room: window.__racing?.net?.room, name: window.__racing?.net?.players.get( window.__racing.net.id )?.name, code: new URLSearchParams( location.search ).get( 'room' ), stored: localStorage.getItem( 'racing.name' ) } )` ) );
		check( /^[A-Z0-9]{4}$/.test( daveInfo.room || '' ) && daveInfo.code === daveInfo.room, 'room code generated and reflected in URL', JSON.stringify( daveInfo ) );
		check( daveInfo.name === 'Dave' && daveInfo.stored === 'Dave', 'name persisted to localStorage' );

		// Errors (ignore favicon 404s / non-fatal network noise)
		for ( const [ name, page ] of [ [ 'Alice', alice ], [ 'Bob', bob ], [ 'Carol', carol ], [ 'Lobby', lobby ] ] ) {

			const errs = page.errors().filter( ( e ) => ! /favicon/.test( e ) );
			check( errs.length === 0, `${ name } has no console errors`, errs.join( ' | ' ) );

		}

		alice.close();
		bob.close();
		carol.close();
		lobby.close();

	} finally {

		try { chrome.kill( 'SIGKILL' ); } catch {}
		try { fs.rmSync( userDir, { recursive: true, force: true } ); } catch {}

	}

	console.log( failures === 0 ? '\nALL BROWSER TESTS PASSED' : `\n${ failures } BROWSER TEST(S) FAILED` );
	process.exit( failures === 0 ? 0 : 1 );

}

main().catch( ( err ) => {

	console.error( err );
	process.exit( 1 );

} );

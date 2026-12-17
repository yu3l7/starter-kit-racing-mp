import * as THREE from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { LightProbeGridHelper } from 'three/addons/helpers/LightProbeGridHelper.js';
import { createWorldSettings, createWorld, addBroadphaseLayer, addObjectLayer, enableCollision, registerAll, updateWorld, rigidBody, box, MotionType } from 'crashcat';
import { Vehicle, MAX_SPEED } from './Vehicle.js';
import { Camera } from './Camera.js';
import { Controls } from './Controls.js';
import { buildTrack, decodeCells, computeSpawnSlots, computeTrackBounds } from './Track.js';
import { Net } from './Net.js';
import { RemoteCar } from './RemoteCars.js';
import { buildWallColliders, createSphereBody } from './Physics.js';
import { SmokeTrails } from './Particles.js';
import { DriftMarks } from './DriftMarks.js';
import { GameAudio } from './Audio.js';
import { LapTimer } from './LapTimer.js';
import { ColorMapGLTFLoader } from './Loader.js';


const renderer = new THREE.WebGLRenderer( { antialias: true, outputBufferType: THREE.HalfFloatType } );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.setPixelRatio( window.devicePixelRatio );
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const bloomPass = new UnrealBloomPass( new THREE.Vector2( window.innerWidth, window.innerHeight ) );
bloomPass.strength = 0.02;
bloomPass.radius = 0.02;
bloomPass.threshold = 0.5;

renderer.setEffects( [ bloomPass ] );

document.body.appendChild( renderer.domElement );

const scene = new THREE.Scene();
scene.background = new THREE.Color( 0xadb2ba );
scene.fog = new THREE.Fog( 0xadb2ba, 30, 55 );

const dirLight = new THREE.DirectionalLight( 0xffffff, 3 );
dirLight.position.set( 11.4, 15, -5.3 );
dirLight.castShadow = true;
dirLight.shadow.mapSize.setScalar( 4096 );
dirLight.shadow.camera.near = 0.5;
dirLight.shadow.camera.far = 60;
dirLight.shadow.radius = 4;
scene.add( dirLight );

const hemiLight = new THREE.HemisphereLight( 0xc8d8e8, 0x7a8a5a, 2 );
hemiLight.position.copy( dirLight.position )
scene.add( hemiLight );


window.addEventListener( 'resize', () => {

	renderer.setSize( window.innerWidth, window.innerHeight );

} );

const loader = new ColorMapGLTFLoader();

const modelNames = [
	'vehicle-truck-yellow', 'vehicle-truck-green', 'vehicle-truck-purple', 'vehicle-truck-red',
	'track-straight', 'track-corner', 'track-bump', 'track-finish',
	'decoration-empty', 'decoration-forest', 'decoration-tents',
];

const models = {};

async function loadModels() {

	const promises = modelNames.map( ( name ) =>
		new Promise( ( resolve, reject ) => {

			loader.load( `models/${ name }.glb`, ( gltf ) => {

				const meshes = [];
				gltf.scene.traverse( ( child ) => {

					if ( child.isMesh ) {

						child.material.side = THREE.FrontSide;
						meshes.push( child );

					}

				} );

				// Godot imports vehicle models at root_scale=0.5
				if ( name.startsWith( 'vehicle-' ) ) {

					gltf.scene.scale.setScalar( 0.5 );

				}

				if ( meshes.length === 1 ) {

					const mesh = meshes[ 0 ];
					mesh.removeFromParent();
					models[ name ] = mesh;

				} else {

					models[ name ] = gltf.scene;

				}

				resolve();

			}, undefined, reject );

		} )
	);

	await Promise.all( promises );

}

async function init() {

	registerAll();
	await loadModels();

	const params = new URLSearchParams( window.location.search );
	const mapParam = params.get( 'map' );
	const roomParam = ( params.get( 'room' ) || '' ).toUpperCase();

	let customCells = null;
	let spawn = null;

	if ( mapParam ) {

		try {

			customCells = decodeCells( mapParam );

		} catch ( e ) {

			console.warn( 'Invalid map parameter, using default track' );

		}

	}

	// Multiplayer: join the room before building the world so we know our
	// grid slot, vehicle colour and the room's track.
	let net = null;
	let me = null;
	let welcomePlayers = [];
	let welcomeStates = [];

	if ( roomParam ) {

		const conn = await Net.connect( { room: roomParam, name: Net.getName(), map: mapParam } );

		if ( conn.reloaded ) return;

		if ( conn.net && conn.welcome ) {

			net = conn.net;
			me = conn.welcome.players.find( ( p ) => p.id === net.id );
			welcomePlayers = conn.welcome.players.filter( ( p ) => p.id !== net.id );
			welcomeStates = conn.welcome.states || [];

		} else {

			Net.mountLobby( mapParam, conn.error || 'Playing offline' );

		}

	}

	if ( me || ( mapParam && customCells ) ) {

		const slots = computeSpawnSlots( customCells, me ? me.slot + 1 : 1 );
		spawn = slots[ me ? me.slot : 0 ] || slots[ 0 ] || null;

	}

	// Compute track bounds and size physics/shadows to fit
	const bounds = computeTrackBounds( customCells );
	const hw = bounds.halfWidth;
	const hd = bounds.halfDepth;
	const groundSize = Math.max( hw, hd ) * 2 + 20;

	const shadowExtent = Math.max( hw, hd ) + 10;
	dirLight.shadow.camera.left = - shadowExtent;
	dirLight.shadow.camera.right = shadowExtent;
	dirLight.shadow.camera.top = shadowExtent;
	dirLight.shadow.camera.bottom = - shadowExtent;
	dirLight.shadow.camera.updateProjectionMatrix();

	scene.fog.near = groundSize * 0.4;
	scene.fog.far = groundSize * 0.8;

	buildTrack( scene, models, customCells );

	// Probes

	const probeHeight = 6;
	const probes = new LightProbeGrid(
		hw * 2, probeHeight, hd * 2,
		Math.max( 4, Math.round( hw / 4 ) ),
		2,
		Math.max( 4, Math.round( hd / 4 ) ),
	);
	probes.position.set( bounds.centerX, probeHeight / 2, bounds.centerZ );
	probes.bake( renderer, scene, { cubemapSize: 32, near: 0.1, far: groundSize } );
	scene.add( probes );

	// scene.add( new LightProbeGridHelper( probes, 0.5 ) );

	//

	const worldSettings = createWorldSettings();
	worldSettings.gravity = [ 0, - 9.81, 0 ];

	const BPL_MOVING = addBroadphaseLayer( worldSettings );
	const BPL_STATIC = addBroadphaseLayer( worldSettings );
	const OL_MOVING = addObjectLayer( worldSettings, BPL_MOVING );
	const OL_STATIC = addObjectLayer( worldSettings, BPL_STATIC );

	enableCollision( worldSettings, OL_MOVING, OL_STATIC );
	enableCollision( worldSettings, OL_MOVING, OL_MOVING );

	const world = createWorld( worldSettings );
	world._OL_MOVING = OL_MOVING;
	world._OL_STATIC = OL_STATIC;

	buildWallColliders( world, null, customCells );

	const roadHalf = groundSize / 2;
	rigidBody.create( world, {
		shape: box.create( { halfExtents: [ roadHalf, 0.01, roadHalf ] } ),
		motionType: MotionType.STATIC,
		objectLayer: OL_STATIC,
		position: [ bounds.centerX, - 0.125, bounds.centerZ ],
		friction: 5.0,
		restitution: 0.0,
	} );

	const sphereBody = createSphereBody( world, spawn ? spawn.position : null );

	const vehicle = new Vehicle();
	vehicle.rigidBody = sphereBody;
	vehicle.physicsWorld = world;

	if ( spawn ) {

		const [ sx, sy, sz ] = spawn.position;
		vehicle.spherePos.set( sx, sy, sz );
		vehicle.prevModelPos.set( sx, 0, sz );
		vehicle.spawnPos.set( sx, sy, sz );
		vehicle.spawnAngle = spawn.angle;
		vehicle.container.rotation.y = spawn.angle;

	}

	const localModelName = me && models[ me.model ] ? me.model : 'vehicle-truck-yellow';
	const vehicleGroup = vehicle.init( models[ localModelName ] );
	scene.add( vehicleGroup );

	dirLight.target = vehicleGroup;

	const cam = new Camera();
	scene.add( cam.debug );

	const controls = new Controls();

	const particles = new SmokeTrails( scene );
	const driftMarks = new DriftMarks( scene, mapParam );

	const audio = new GameAudio();
	audio.init( cam.camera, vehicleGroup );

	const lapTimer = new LapTimer( customCells, mapParam );

	// ── Multiplayer ────────────────────────────────────────

	const remoteCars = new Map();

	if ( net ) {

		const addRemoteCar = ( player ) => {

			if ( ! player || player.id === net.id || remoteCars.has( player.id ) ) return null;
			const car = new RemoteCar( models, scene, player, world );
			remoteCars.set( player.id, car );
			return car;

		};

		for ( const player of welcomePlayers ) addRemoteCar( player );

		net.on( 'playerJoined', ( player ) => {

			if ( addRemoteCar( player ) ) Net.toast( `${ player.name } joined` );

		} );

		net.on( 'playerLeft', ( id ) => {

			const car = remoteCars.get( id );
			if ( car ) {

				car.dispose();
				remoteCars.delete( id );

			}

		} );

		net.on( 'state', ( state ) => {

			const car = remoteCars.get( state.id );
			if ( car ) car.pushState( state );

		} );

		net.on( 'lapDone', ( info ) => {

			const mins = Math.floor( info.time / 60 );
			const secs = ( info.time - mins * 60 ).toFixed( 2 ).padStart( 5, '0' );
			Net.toast( `${ info.name } — lap ${ info.lap }: ${ mins }:${ secs }` );

		} );

		net.initHUD();

		lapTimer.onLap = ( { time, lap } ) => net.sendLap( time, lap );

		for ( const s of welcomeStates ) {

			const car = remoteCars.get( s.id );
			if ( car ) car.pushState( s );

		}

	} else {

		Net.mountLobby( mapParam );

	}

	const _forward = new THREE.Vector3();
	const _camLead = new THREE.Vector3();
	const _up = new THREE.Vector3( 0, 1, 0 );
	const _relVel = new THREE.Vector3();

	// Debug / test handle.
	window.__racing = {
		vehicle, remoteCars, net, lapTimer, controls, world, sphereBody,
		lastCarCollision: null,
		teleport( x, z, angle = 0 ) {

			rigidBody.setPosition( world, sphereBody, [ x, 0.5, z ], true );
			rigidBody.setLinearVelocity( world, sphereBody, [ 0, 0, 0 ] );
			rigidBody.setAngularVelocity( world, sphereBody, [ 0, 0, 0 ] );
			vehicle.spherePos.set( x, 0.5, z );
			vehicle.prevModelPos.set( x, 0, z );
			vehicle.linearSpeed = 0;
			vehicle.angularSpeed = 0;
			vehicle.acceleration = 0;
			vehicle.container.position.set( x, 0, z );
			vehicle.container.quaternion.setFromAxisAngle( _up, angle );

		},
	};

	const contactListener = {
		onContactAdded( bodyA, bodyB ) {

			if ( bodyA !== sphereBody && bodyB !== sphereBody ) return;

			const other = bodyA === sphereBody ? bodyB : bodyA;
			const remote = other ? other.userData : null;

			// Car-to-car collision against a remote player's kinematic proxy.
			if ( remote && remote.velocity ) {

				_relVel.copy( vehicle.sphereVel ).sub( remote.velocity );
				const impactSpeed = Math.min( _relVel.length(), 8 );

				if ( impactSpeed > 0.05 ) {

					audio.playImpact( impactSpeed );
					vehicle.bump( impactSpeed );

					if ( window.__racing ) {

						window.__racing.lastCarCollision = {
							otherId: remote.id,
							otherName: remote.name,
							speed: impactSpeed,
							time: performance.now(),
						};

					}

				}

				return;

			}

			_forward.set( 0, 0, 1 ).applyQuaternion( vehicle.container.quaternion );
			_forward.y = 0;
			_forward.normalize();

			const impactVelocity = Math.abs( vehicle.modelVelocity.dot( _forward ) );
			audio.playImpact( impactVelocity );

		}
	};

	const timer = new THREE.Timer();

	function animate() {

		requestAnimationFrame( animate );

		timer.update();
		const dt = Math.min( timer.getDelta(), 1 / 30 );

		const input = controls.update();

		// Move remote cars + kinematic proxies before stepping physics so
		// car-to-car contacts are resolved this frame.
		for ( const car of remoteCars.values() ) car.update( dt );

		updateWorld( world, contactListener, dt );

		vehicle.update( dt, input );

		dirLight.position.set(
			vehicle.spherePos.x + 11.4,
			15,
			vehicle.spherePos.z - 5.3
		);

		const mv = vehicle.modelVelocity;
		_camLead.set( 0, 0, 1 ).applyQuaternion( vehicle.container.quaternion ).multiplyScalar( Math.sqrt( mv.x * mv.x + mv.z * mv.z ) );
		cam.update( dt, vehicle.spherePos, _camLead );
		particles.update( dt, vehicle );
		driftMarks.update( dt, vehicle );
		audio.update( dt, vehicle.linearSpeed / MAX_SPEED, input.z, vehicle.driftIntensity );

		const hasInput = input.touchActive || Math.abs( input.x ) > 0.05 || Math.abs( input.z ) > 0.05;
		lapTimer.update( dt, vehicle.spherePos, hasInput );

		if ( net ) {

			net._stateTimer = ( net._stateTimer || 0 ) + dt;

			if ( net._stateTimer >= 0.05 ) {

				net._stateTimer = 0;

				const p = vehicle.container.position;
				const q = vehicle.container.quaternion;

				net.sendState( {
					p: [ p.x, p.y, p.z ],
					q: [ q.x, q.y, q.z, q.w ],
					v: vehicle.linearSpeed,
					a: vehicle.acceleration,
					x: vehicle.inputX,
					d: vehicle.driftIntensity,
				} );

			}

		}

		renderer.render( scene, cam.camera );

	}

	animate();

}

init();

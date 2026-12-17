import * as THREE from 'three';
import { Vehicle } from './Vehicle.js';
import { createRemoteSphereBody, moveRemoteSphereBody, snapRemoteSphereBody, removeRemoteSphereBody } from './Physics.js';

// Remote players are synced as ghost visuals + a kinematic physics proxy:
// the proxy lets the local car collide with other players' cars.

const INTERP_DELAY = 0.12; // seconds behind real time
const MAX_SAMPLES = 32;
const SPHERE_CENTER_Y = 0.5; // state position is the car base; sphere center is 0.5 above

const _pos = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qArr = [ 0, 0, 0, 1 ];
const _center = [ 0, 0, 0 ];

export class RemoteCar {

	constructor( models, scene, player, world = null ) {

		this.id = player.id;
		this.name = player.name;
		this.modelName = player.model;
		this.scene = scene;
		this.world = world;

		this.vehicle = new Vehicle();
		this.group = this.vehicle.init( models[ player.model ] || models[ 'vehicle-truck-yellow' ] );
		this.group.visible = false;
		scene.add( this.group );

		this.samples = [];
		this.latest = null;
		this.drift = 0;

		// Physics proxy (kinematic sphere), created once the first snapshot arrives.
		this.body = null;
		this.velocity = new THREE.Vector3();
		this._lastCenter = new THREE.Vector3();

	}

	pushState( s ) {

		const t = performance.now() / 1000;
		const sample = { t, p: s.p, q: s.q, v: s.v || 0, a: s.a || 0, x: s.x || 0, d: s.d || 0 };
		this.latest = sample;
		this.samples.push( sample );
		if ( this.samples.length > MAX_SAMPLES ) this.samples.shift();
		this.group.visible = true;

		if ( this.world && ! this.body ) {

			this.body = createRemoteSphereBody( this.world, [ s.p[ 0 ], s.p[ 1 ] + SPHERE_CENTER_Y, s.p[ 2 ] ] );
			this.body.userData = this;
			this._lastCenter.set( s.p[ 0 ], s.p[ 1 ] + SPHERE_CENTER_Y, s.p[ 2 ] );

		}

	}

	update( dt ) {

		if ( ! this.samples.length ) return;

		const renderTime = performance.now() / 1000 - INTERP_DELAY;

		// Find the two samples bracketing renderTime.
		let a = null, b = null;
		for ( let i = this.samples.length - 1; i >= 0; i -- ) {

			if ( this.samples[ i ].t <= renderTime ) {

				a = this.samples[ i ];
				b = this.samples[ i + 1 ] || null;
				break;

			}

		}

		if ( ! a ) {

			// Buffer only holds newer samples: show the oldest one.
			a = this.samples[ 0 ];
			b = this.samples[ 1 ] || null;

		}

		let alpha = 0;
		if ( b && b.t > a.t ) alpha = THREE.MathUtils.clamp( ( renderTime - a.t ) / ( b.t - a.t ), 0, 1 );
		else b = null;

		const p0 = a.p;
		if ( b ) {

			const p1 = b.p;
			_pos.set(
				p0[ 0 ] + ( p1[ 0 ] - p0[ 0 ] ) * alpha,
				p0[ 1 ] + ( p1[ 1 ] - p0[ 1 ] ) * alpha,
				p0[ 2 ] + ( p1[ 2 ] - p0[ 2 ] ) * alpha
			);
			_qa.set( a.q[ 0 ], a.q[ 1 ], a.q[ 2 ], a.q[ 3 ] );
			_qb.set( b.q[ 0 ], b.q[ 1 ], b.q[ 2 ], b.q[ 3 ] );
			_qa.slerp( _qb, alpha );
			this.group.quaternion.copy( _qa );

		} else {

			_pos.set( p0[ 0 ], p0[ 1 ], p0[ 2 ] );
			this.group.quaternion.set( a.q[ 0 ], a.q[ 1 ], a.q[ 2 ], a.q[ 3 ] );

		}

		this.group.position.copy( _pos );

		// Drive the kinematic proxy towards the interpolated pose so crashcat
		// resolves contacts with the local car.
		if ( this.body && this.world ) {

			const q = this.group.quaternion;
			_qArr[ 0 ] = q.x; _qArr[ 1 ] = q.y; _qArr[ 2 ] = q.z; _qArr[ 3 ] = q.w;
			_center[ 0 ] = _pos.x; _center[ 1 ] = _pos.y + SPHERE_CENTER_Y; _center[ 2 ] = _pos.z;

			const dx = _center[ 0 ] - this._lastCenter.x;
			const dy = _center[ 1 ] - this._lastCenter.y;
			const dz = _center[ 2 ] - this._lastCenter.z;
			const stepDistSq = dx * dx + dy * dy + dz * dz;

			if ( stepDistSq > 9 ) {

				// Teleport / respawn jump: snap the proxy, don't sweep it.
				snapRemoteSphereBody( this.world, this.body, _center, _qArr );
				this.velocity.set( 0, 0, 0 );

			} else {

				moveRemoteSphereBody( this.world, this.body, _center, _qArr, dt );

				if ( dt > 0 ) {

					this.velocity.set( dx / dt, dy / dt, dz / dt );

				}

			}

			this._lastCenter.set( _center[ 0 ], _center[ 1 ], _center[ 2 ] );

		}

		// Cosmetic body/wheel animation driven by the latest snapshot values.
		const src = b || a;
		const veh = this.vehicle;
		veh.inputX = src.x;
		veh.driftIntensity = src.d;
		veh.linearSpeed = src.v;
		veh.acceleration = src.a;
		veh.updateBody( dt );
		veh.updateWheels( dt );

	}

	dispose() {

		if ( this.body && this.world ) {

			removeRemoteSphereBody( this.world, this.body );
			this.body = null;

		}

		this.scene.remove( this.group );
		this.samples.length = 0;

	}

}

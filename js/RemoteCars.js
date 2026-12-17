import * as THREE from 'three';
import { Vehicle } from './Vehicle.js';

// Remote players are rendered as ghost cars: position/rotation come from
// server-relayed snapshots, interpolated with a small delay for smoothness.

const INTERP_DELAY = 0.12; // seconds behind real time
const MAX_SAMPLES = 32;

const _pos = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();

export class RemoteCar {

	constructor( models, scene, player ) {

		this.id = player.id;
		this.name = player.name;
		this.modelName = player.model;
		this.scene = scene;

		this.vehicle = new Vehicle();
		this.group = this.vehicle.init( models[ player.model ] || models[ 'vehicle-truck-yellow' ] );
		this.group.visible = false;
		scene.add( this.group );

		this.samples = [];
		this.latest = null;
		this.drift = 0;

	}

	pushState( s ) {

		const t = performance.now() / 1000;
		const sample = { t, p: s.p, q: s.q, v: s.v || 0, a: s.a || 0, x: s.x || 0, d: s.d || 0 };
		this.latest = sample;
		this.samples.push( sample );
		if ( this.samples.length > MAX_SAMPLES ) this.samples.shift();
		this.group.visible = true;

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

		this.scene.remove( this.group );
		this.samples.length = 0;

	}

}

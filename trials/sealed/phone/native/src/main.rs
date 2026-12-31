// The same proof (two amounts) with the established Rust library, for speed in native code.
use bulletproofs::{BulletproofGens, PedersenGens, RangeProof};
use curve25519_dalek::scalar::Scalar;
use merlin::Transcript;
use std::time::Instant;
fn main() {
    let t = Instant::now();
    let (pc, bp) = (PedersenGens::default(), BulletproofGens::new(32, 2));
    println!("start-up: {:.1} ms", t.elapsed().as_secs_f64() * 1e3);
    let mut rng = rand::thread_rng();
    let r = [Scalar::random(&mut rng), Scalar::random(&mut rng)];
    for bits in [16usize, 32] {
        let n = 50;
        let make = || RangeProof::prove_multiple(&bp, &pc, &mut Transcript::new(b"trial"), &[120, 480], &r, bits).unwrap();
        let (proof, vs) = make();
        let t = Instant::now();
        for _ in 0..n { make(); }
        let p = t.elapsed().as_secs_f64() * 1e3 / n as f64;
        let t = Instant::now();
        for _ in 0..n { proof.verify_multiple(&bp, &pc, &mut Transcript::new(b"trial"), &vs, bits).unwrap(); }
        println!("{bits} bits: make {p:.2} ms, check {:.2} ms, {} bytes", t.elapsed().as_secs_f64() * 1e3 / n as f64, proof.to_bytes().len());
    }
}

//! Validate an existing release before importing any APT signing material.
use std::{env, fs, process::ExitCode};
use ummka_install_deb::signature::{release_key, verify};

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    let [version, deb, signature] = args.as_slice() else {
        eprintln!("Usage: verify-apt VERSION DEB SIGNATURE");
        return ExitCode::FAILURE;
    };
    let Ok(mut file) = fs::File::open(deb) else {
        return ExitCode::FAILURE;
    };
    let Ok(encoded) = fs::read_to_string(signature) else {
        return ExitCode::FAILURE;
    };
    match verify(&mut file, &release_key(), encoded.trim(), version) {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("Release verification failed for {version}: {reason:?}");
            ExitCode::FAILURE
        }
    }
}

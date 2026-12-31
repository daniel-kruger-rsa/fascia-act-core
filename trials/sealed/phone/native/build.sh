# In WSL. Rust goes into ~/act-trial-rust only, and nothing outside it is changed.
set -e
export RUSTUP_HOME=~/act-trial-rust/rustup CARGO_HOME=~/act-trial-rust/cargo CARGO_TARGET_DIR=~/act-trial-rust/target
export PATH=$CARGO_HOME/bin:$PATH
if [ ! -x $CARGO_HOME/bin/cargo ]; then
  mkdir -p ~/act-trial-rust/dl && curl -sSf -o ~/act-trial-rust/dl/rustup-init https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init
  chmod +x ~/act-trial-rust/dl/rustup-init
  ~/act-trial-rust/dl/rustup-init -y --no-modify-path --profile minimal -t aarch64-linux-android -t x86_64-linux-android 2>&1 | tail -2
fi
BIN=$(ls -d ~/fascia-build/sdk/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin)
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$BIN/aarch64-linux-android28-clang CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER=$BIN/x86_64-linux-android28-clang
export CC_aarch64_linux_android=$BIN/aarch64-linux-android28-clang CC_x86_64_linux_android=$BIN/x86_64-linux-android28-clang AR_aarch64_linux_android=$BIN/llvm-ar AR_x86_64_linux_android=$BIN/llvm-ar
cd "$(dirname "$0")"
cargo build --release -j 4 --target aarch64-linux-android --target x86_64-linux-android 2>&1 | tail -15
mkdir -p ../build/arm64-v8a ../build/x86_64
cp $CARGO_TARGET_DIR/aarch64-linux-android/release/native-bench ../build/arm64-v8a/
cp $CARGO_TARGET_DIR/x86_64-linux-android/release/native-bench ../build/x86_64/

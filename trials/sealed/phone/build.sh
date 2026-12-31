# In WSL: compiles the runner against the Hermes and JSI libraries that the app's own build left in Gradle's cache.
set -e
cd "$(dirname "$0")"
T=~/.gradle/caches/9.3.1/transforms
H=$(ls -d $T/*/transformed/hermes-android-250829098.0.17-release | head -1)
J=$(ls -d $T/*/transformed/react-android-0.86.3-release | head -1)
BIN=$(ls -d ~/fascia-build/sdk/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin)
for p in ${1:-arm64-v8a:aarch64 x86_64:x86_64}; do
  abi=${p%%:*}; cpu=${p##*:}; out=build/$abi; mkdir -p $out
  L="$H/prefab/modules/hermesvm/libs/android.$abi/libhermesvm.so $J/jni/$abi/libjsi.so"
  $BIN/$cpu-linux-android28-clang++ -std=c++20 -O2 -shared -fPIC -I$H/prefab/modules/hermesvm/include -I$J/prefab/modules/jsi/include runner.cpp $L -o $out/librunner.so
  $BIN/$cpu-linux-android28-clang -O2 launcher.c -ldl -o $out/runner
  cp $L $J/jni/$abi/libc++_shared.so $J/jni/$abi/libfbjni.so $out/
done
ls -l build/*

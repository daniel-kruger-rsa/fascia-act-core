# In Git Bash: bundles a script as the app's release build does, and runs it on the phone (or emulator) that adb finds.
# Leaves nothing behind on the device.   ./run.sh bench.js [adb serial]
set -e
cd "$(dirname "$0")"; export MSYS_NO_PATHCONV=1
ADB="/c/Android/sdk/platform-tools/adb.exe ${2:+-s $2}"
../../../../fascia-passport-core/node_modules/.bin/esbuild "$1" --bundle --format=iife --target=es2022 --inject:./prelude.js --outfile=build/out.js --log-level=warning
../../../../fascia-app/node_modules/hermes-compiler/hermesc/win64-bin/hermesc.exe -emit-binary -O -w -out build/out.hbc build/out.js
ABI=$($ADB shell getprop ro.product.cpu.abi | tr -d '\r'); D=/data/local/tmp/act-sealed-trial
$ADB shell "getprop ro.product.model; mkdir -p $D" 
$ADB push build/$ABI/. $D/ >/dev/null; $ADB push build/out.hbc $D/ >/dev/null
$ADB shell "cd $D && chmod 755 runner native-bench; echo "-- native"; ./native-bench; echo "-- JavaScript, as in the app"; LD_LIBRARY_PATH=$D ./runner out.hbc; rm -rf $D"

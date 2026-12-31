// Runs a script or Hermes bytecode on the same Hermes engine as the Fascia app, from adb shell. No app needed.
#include <hermes/hermes.h>
#include <jsi/jsi.h>
#include <sys/random.h>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iterator>
using namespace facebook;
struct Bytes : jsi::Buffer {
  std::string d;
  size_t size() const override { return d.size(); }
  const uint8_t* data() const override { return reinterpret_cast<const uint8_t*>(d.data()); }
};
extern "C" int run(int argc, char** argv) {
  auto b = std::make_shared<Bytes>();
  std::ifstream f(argv[1], std::ios::binary);
  b->d.assign(std::istreambuf_iterator<char>(f), {});
  auto rt = facebook::hermes::makeHermesRuntime(::hermes::vm::RuntimeConfig::Builder().withMicrotaskQueue(true).build());
  auto def = [&](const char* n, unsigned c, jsi::HostFunctionType fn) {
    rt->global().setProperty(*rt, n, jsi::Function::createFromHostFunction(*rt, jsi::PropNameID::forAscii(*rt, n), c, fn));
  };
  def("__print", 1, [](jsi::Runtime& r, const jsi::Value&, const jsi::Value* a, size_t) {
    printf("%s\n", a[0].toString(r).utf8(r).c_str()); fflush(stdout);
    return jsi::Value::undefined();
  });
  def("__now", 0, [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count());
  });
  def("__random", 1, [](jsi::Runtime& r, const jsi::Value&, const jsi::Value* a, size_t) {
    auto o = a[0].asObject(r);
    auto buf = o.getProperty(r, "buffer").asObject(r).getArrayBuffer(r);
    size_t off = o.getProperty(r, "byteOffset").asNumber(), len = o.getProperty(r, "byteLength").asNumber();
    if (getrandom(buf.data(r) + off, len, 0) != (ssize_t)len) throw jsi::JSError(r, "getrandom");
    return jsi::Value::undefined();
  });
  try {
    rt->evaluateJavaScript(b, "trial");
    rt->drainMicrotasks();
    return 0;
  } catch (const std::exception& e) {
    printf("FAILED %s\n", e.what());
    return 1;
  }
}

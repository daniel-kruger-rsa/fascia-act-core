// Loads Android's own libraries first, then the runner with its symbols kept private.
// libjsi.so exports a variable named sdallocx, which Android's libcrypto would otherwise call as a function and crash.
#include <dlfcn.h>
#include <stdio.h>
int main(int argc, char** argv) {
  int (*run)(int, char**) = 0;
  void* h = dlopen("libandroid.so", RTLD_NOW) ? dlopen("librunner.so", RTLD_NOW | RTLD_LOCAL) : 0;
  if (h) *(void**)&run = dlsym(h, "run");
  if (!run) { printf("FAILED %s\n", dlerror()); return 1; }
  return run(argc, argv);
}

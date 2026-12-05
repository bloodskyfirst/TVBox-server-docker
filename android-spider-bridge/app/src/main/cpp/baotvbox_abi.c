/*
 * 该库不提供业务逻辑，也不会被 Java 代码主动加载。
 * APK 中的 ARM64 原生库会让 amd64 ReDroid 将桥接进程交给 Native Bridge，
 * 从而允许第三方 CatVod JAR 在运行时动态加载自带的 ARM64 .so。
 */
__attribute__((visibility("default")))
int baotvbox_android_spider_abi_anchor(void) {
    return 1;
}

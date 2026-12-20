#define __STDC_WANT_LIB_EXT1__ 1
#include <node_api.h>
#include <Security/Security.h>
#include <dlfcn.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

extern int32_t KTeamCheckDisclosure(const char *json);
extern int32_t KTeamPressDisclosure(const char *json);

// Use the actual mapped images, never a path, PID or process type supplied by JS.
static bool trustedHost(void) {
    char path[PATH_MAX], executable[PATH_MAX], image[PATH_MAX];
    uint32_t size = sizeof(path);
    Dl_info info;
    if (!pthread_main_np() || _NSGetExecutablePath(path, &size) ||
        !realpath(path, executable) || !dladdr((const void *)&trustedHost, &info) ||
        !realpath(info.dli_fname, image)) return false;
    const char suffix[] = ".app/Contents/MacOS/KTeam";
    size_t length = strlen(executable);
    if (length < sizeof(suffix) || strcmp(executable + length - sizeof(suffix) + 1, suffix)) return false;
    executable[length - strlen("MacOS/KTeam")] = '\0';
    if (strlcat(executable, "Resources/voice-disclosure.node", sizeof(executable)) >= sizeof(executable)
        || strcmp(executable, image)) return false;

    SecCodeRef host = NULL;
    SecStaticCodeRef addon = NULL;
    SecRequirementRef requirement = NULL;
    CFDictionaryRef appInfo = NULL, moduleInfo = NULL;
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)image, strlen(image), false);
    bool trusted = false;
    if (url && SecCodeCopySelf(kSecCSDefaultFlags, &host) == errSecSuccess &&
        SecRequirementCreateWithString(CFSTR("identifier \"com.kteam.desktop\" and anchor apple generic "
            "and certificate 1[field.1.2.840.113635.100.6.2.6] exists "
            "and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"),
            kSecCSDefaultFlags, &requirement) == errSecSuccess &&
        SecCodeCheckValidity(host, kSecCSDefaultFlags, requirement) == errSecSuccess &&
        SecStaticCodeCreateWithPath(url, kSecCSDefaultFlags, &addon) == errSecSuccess &&
        SecStaticCodeCheckValidity(addon, kSecCSDefaultFlags, NULL) == errSecSuccess &&
        SecCodeCopySigningInformation(host, kSecCSSigningInformation, &appInfo) == errSecSuccess &&
        SecCodeCopySigningInformation(addon, kSecCSSigningInformation, &moduleInfo) == errSecSuccess) {
        CFTypeRef team = CFDictionaryGetValue(appInfo, kSecCodeInfoTeamIdentifier);
        CFTypeRef moduleTeam = CFDictionaryGetValue(moduleInfo, kSecCodeInfoTeamIdentifier);
        trusted = team && moduleTeam && CFEqual(team, moduleTeam);
    }
    if (moduleInfo) CFRelease(moduleInfo);
    if (appInfo) CFRelease(appInfo);
    if (addon) CFRelease(addon);
    if (requirement) CFRelease(requirement);
    if (host) CFRelease(host);
    if (url) CFRelease(url);
    return trusted;
}

static napi_value handle(napi_env env, napi_callback_info info, bool submit) {
    napi_value argv[2], result;
    size_t argc = 2, length, written;
    char json[16384];
    bool ok = false;
    if (pthread_main_np() && napi_get_cb_info(env, info, &argc, argv, NULL, NULL) == napi_ok &&
        argc == 1 && napi_get_value_string_utf8(env, argv[0], NULL, 0, &length) == napi_ok &&
        length > 0 && length < sizeof(json)) {
        if (napi_get_value_string_utf8(env, argv[0], json, sizeof(json), &written) == napi_ok &&
            written == length && !memchr(json, 0, written)) {
            ok = (submit ? KTeamPressDisclosure(json) : KTeamCheckDisclosure(json)) == 1;
        }
        memset_s(json, sizeof(json), 0, sizeof(json));
    }
    return napi_get_boolean(env, ok, &result) == napi_ok ? result : NULL;
}

static napi_value eligible(napi_env env, napi_callback_info info) {
    return handle(env, info, false);
}

static napi_value press(napi_env env, napi_callback_info info) {
    return handle(env, info, true);
}

NAPI_MODULE_INIT() {
    if (!trustedHost()) {
        napi_throw_error(env, "ERR_KTEAM_HOST", "KTeam main application required");
        return NULL;
    }
    napi_property_descriptor methods[] = {
        {.utf8name = "eligible", .method = eligible, .attributes = napi_enumerable},
        {.utf8name = "press", .method = press, .attributes = napi_enumerable}
    };
    if (napi_define_properties(env, exports, 2, methods) != napi_ok) return NULL;
    return exports;
}

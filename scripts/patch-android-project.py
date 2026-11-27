"""Configure Tauri's generated Android Gradle project after `cargo tauri android init`."""

from pathlib import Path
import re
import shutil
import xml.etree.ElementTree as ET

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)

ROOT = Path(__file__).resolve().parent.parent
GEN_ANDROID = ROOT / "src-tauri" / "gen" / "android"
APP_DIR = GEN_ANDROID / "app"
MANIFEST_PATH = APP_DIR / "src" / "main" / "AndroidManifest.xml"
BUILD_GRADLE_PATH = APP_DIR / "build.gradle.kts"
PROGUARD_DST = APP_DIR / "proguard-rules.pro"
NET_SEC_DST = APP_DIR / "src" / "main" / "res" / "xml" / "network_security_config.xml"


def copy_assets() -> None:
    NET_SEC_DST.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "scripts" / "android-network-security-config.xml", NET_SEC_DST)
    shutil.copyfile(ROOT / "scripts" / "android-proguard-rules.pro", PROGUARD_DST)


def patch_manifest() -> None:
    tree = ET.parse(MANIFEST_PATH)
    manifest = tree.getroot()
    attr_name = f"{{{ANDROID_NS}}}name"
    attr_required = f"{{{ANDROID_NS}}}required"
    attr_value = f"{{{ANDROID_NS}}}value"

    existing_perms = {
        el.get(attr_name) for el in manifest.findall("uses-permission")
    }
    for perm in ("android.permission.CAMERA", "android.permission.VIBRATE"):
        if perm not in existing_perms:
            el = ET.Element("uses-permission", {attr_name: perm})
            manifest.insert(0, el)

    existing_features = {
        el.get(attr_name) for el in manifest.findall("uses-feature")
    }
    if "android.hardware.camera.any" not in existing_features:
        el = ET.Element(
            "uses-feature",
            {attr_name: "android.hardware.camera.any", attr_required: "false"},
        )
        manifest.insert(0, el)

    app = manifest.find("application")
    if app is None:
        raise RuntimeError("Missing <application> element in AndroidManifest.xml")

    app.set(f"{{{ANDROID_NS}}}networkSecurityConfig", "@xml/network_security_config")
    app.set(f"{{{ANDROID_NS}}}usesCleartextTraffic", "true")

    meta_names = {el.get(attr_name) for el in app.findall("meta-data")}
    if "com.google.mlkit.vision.DEPENDENCIES" not in meta_names:
        app.append(
            ET.Element(
                "meta-data",
                {attr_name: "com.google.mlkit.vision.DEPENDENCIES", attr_value: "barcode"},
            )
        )

    ET.indent(tree, space="    ")
    tree.write(MANIFEST_PATH, encoding="utf-8", xml_declaration=True)


def patch_build_gradle() -> None:
    if not BUILD_GRADLE_PATH.exists():
        return
    text = BUILD_GRADLE_PATH.read_text(encoding="utf-8")

    # Disable R8 shrinking on release APKs so CameraX/ML Kit/Tauri reflection never strips runtime classes.
    text = re.sub(r"\bisMinifyEnabled\s*=\s*true\b", "isMinifyEnabled = false", text)
    text = re.sub(r"\bminifyEnabled\s*=\s*true\b", "minifyEnabled = false", text)
    text = re.sub(r"\bisShrinkResources\s*=\s*true\b", "isShrinkResources = false", text)

    if "isMinifyEnabled" not in text and 'getByName("release")' in text:
        text = text.replace(
            'getByName("release") {',
            'getByName("release") {\n            isMinifyEnabled = false\n            isShrinkResources = false',
            1,
        )
    elif "isMinifyEnabled" not in text and "release {" in text:
        text = text.replace(
            "release {",
            "release {\n            isMinifyEnabled = false\n            isShrinkResources = false",
            1,
        )

    BUILD_GRADLE_PATH.write_text(text, encoding="utf-8")


def main() -> None:
    if not MANIFEST_PATH.exists():
        raise FileNotFoundError(f"AndroidManifest.xml not found at {MANIFEST_PATH}")
    copy_assets()
    patch_manifest()
    patch_build_gradle()
    print("Patched Android manifest, ProGuard rules, and release Gradle build settings.")


if __name__ == "__main__":
    main()

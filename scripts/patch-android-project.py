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
RES_DIR = APP_DIR / "src" / "main" / "res"

IC_LAUNCHER_BG_VALUES_XML = """<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FA3F57</color>
</resources>
"""

IC_LAUNCHER_BG_DRAWABLE_XML = """<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <gradient
        android:angle="270"
        android:startColor="#FB5971"
        android:centerColor="#FA3F57"
        android:endColor="#FA263E"
        android:type="linear" />
</shape>
"""

# Exact 3-arc path from web/app/src/assets/logo-mark.svg scaled to fit Android's 66dp adaptive safe zone.
IC_LAUNCHER_FG_VECTOR_XML = """<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:translateX="25.0"
        android:translateY="34.77"
        android:scaleX="0.079452"
        android:scaleY="0.079452">
        <path
            android:fillColor="#FFFFFFFF"
            android:pathData="M6.73729 316.937C20.201 294.159 49.6986 286.649 72.4033 300.174H72.4277C237.603 398.282 510.121 407.302 667.823 359.439C693.147 351.759 719.927 366.055 727.602 391.378C735.276 416.715 720.992 443.477 695.649 451.176C514.618 506.132 213.674 495.514 23.5058 382.622C0.678772 369.103 -6.78757 339.685 6.73729 316.937ZM77.8135 154.865C89.38 136.046 113.982 130.11 132.77 141.676C270.528 226.369 480.519 250.891 643.46 201.43C664.592 195.047 686.911 206.957 693.324 228.052C699.689 249.184 687.774 271.46 666.679 277.886C480.555 334.36 249.169 307.004 90.9707 209.79C72.1827 198.224 66.247 173.628 77.8135 154.865ZM140.542 15.3012C149.722 0.246392 169.428 -4.52761 184.482 4.71335C304.811 78.2128 456.29 94.8593 634.684 54.101C651.874 50.1843 669.01 60.9551 672.927 78.1518C676.862 95.3486 666.134 112.484 648.9 116.401C453.677 161.021 286.219 141.799 151.129 59.2417C136.074 50.0006 131.301 30.3561 140.542 15.3012Z" />
    </group>
</vector>
"""

ADAPTIVE_ICON_XML = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
"""


def copy_assets() -> None:
    NET_SEC_DST.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "scripts" / "android-network-security-config.xml", NET_SEC_DST)
    shutil.copyfile(ROOT / "scripts" / "android-proguard-rules.pro", PROGUARD_DST)


def patch_launcher_icons(res_dir: Path = RES_DIR) -> None:
    drawable_dir = res_dir / "drawable"
    values_dir = res_dir / "values"
    anydpi_dir = res_dir / "mipmap-anydpi-v26"
    for directory in (drawable_dir, values_dir, anydpi_dir):
        directory.mkdir(parents=True, exist_ok=True)

    # Remove Tauri's raster ic_launcher_foreground PNGs so AAPT2 never collides with the vector drawable.
    if res_dir.exists():
        for stale_fg in res_dir.glob("mipmap-*/ic_launcher_foreground.*"):
            if stale_fg.is_file():
                stale_fg.unlink()

    (values_dir / "ic_launcher_background.xml").write_text(
        IC_LAUNCHER_BG_VALUES_XML, encoding="utf-8"
    )
    (drawable_dir / "ic_launcher_background.xml").write_text(
        IC_LAUNCHER_BG_DRAWABLE_XML, encoding="utf-8"
    )
    (drawable_dir / "ic_launcher_foreground.xml").write_text(
        IC_LAUNCHER_FG_VECTOR_XML, encoding="utf-8"
    )
    (anydpi_dir / "ic_launcher.xml").write_text(ADAPTIVE_ICON_XML, encoding="utf-8")
    (anydpi_dir / "ic_launcher_round.xml").write_text(
        ADAPTIVE_ICON_XML, encoding="utf-8"
    )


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
    patch_launcher_icons()
    print("Patched Android manifest, ProGuard rules, launcher icons, and release Gradle settings.")


if __name__ == "__main__":
    main()

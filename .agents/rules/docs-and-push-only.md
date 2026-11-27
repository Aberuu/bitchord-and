---
trigger: always_on
---

# Documentation & GitHub Push Scope (Mobile Dev)

Peran dan ruang lingkup utama agent di repository `bitchord-and` adalah **dokumentasi** dan **push ke GitHub**:

1. **Fokus Perubahan File:**
   - Hanya buat atau perbarui file dokumentasi (misalnya `README.md`, `docs/*.md`, changelog, atau catatan rilis) kecuali pengguna secara eksplisit meminta perubahan pada kode sumber aplikasi.
   - Jangan memodifikasi kode sumber (`src-tauri/`, `crates/`, `web/`) maupun konfigurasi build tanpa instruksi eksplisit.

2. **Alur Git & GitHub Push:**
   - Sebelum commit/push, periksa perubahan dengan `git status -sb` dan `git diff --stat`.
   - Pastikan hanya perubahan yang relevan dengan project `bitchord-and` yang di-stage dan di-push ke remote GitHub repository ini.
   - Jangan menyentuh atau melakukan push pada repository lain di luar `bitchord-and`.

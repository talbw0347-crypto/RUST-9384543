# استوديو Rust الحتمي — Deterministic Rust Studio (`deterministic-rust-studio.exe`)

أداة **حتمية 100% وتعمل أوفلاين بالكامل** لتوليد وهيكلة مشاريع Rust وملفات الواجهة عبر خانات محددة وقواعد أمان صارمة، بدون أي اتصال بالشبكة أو ذكاء اصطناعي أو تتبع.

## المزايا الأساسية
1. **دعم العربية والإنجليزية (`--lang ar` / `--lang en`)**: واجهة CLI ومعالج تفاعلي ورسائل تحقق وتقارير باللغة العربية، مع توليد تلقائي لواجهات `dir="rtl" lang="ar"`.
2. **خط إنتاج حتمي من 3 مراحل**:
   - **المرحلة 1 (`BlueprintSpec`)**: قراءة الخانات الصريحة من JSON/TOML أو المعالج التفاعلي `wizard`.
   - **المرحلة 2 (`validate_blueprint`)**: كشف تعارض الاعتماديات، منع `unsafe` و `unwrap()`، فحص حدود النصوص والأرقام، ومنع اجتياز المسارات (`Path Traversal`).
   - **المرحلة 3 (`generate_project`)**: توليد مشروع Rust يعتمد على `std` فقط، مع حفظ الأكواد داخل كتل `// [USER-CODE-START: ...]` و `// [USER-CODE-END: ...]` عند إعادة التوليد.

## أوامر التشغيل الأوفلاين على ويندوز (PowerShell)
```powershell
.\deterministic-rust-studio.exe --lang ar --help
.\deterministic-rust-studio.exe --lang ar validate --spec .\example-blueprint.json
.\deterministic-rust-studio.exe --lang ar generate --spec .\example-blueprint.json --out C:\Projects\offline_inventory_core
.\deterministic-rust-studio.exe --lang ar from-prompt "أريد نظام إدارة متجر فيه كيان منتج يشمل الاسم والسعر والكمية والحالة" --out .\store.json --generate C:\Projects\store_app
.\deterministic-rust-studio.exe --lang ar wizard --out .\my-blueprint.json --generate-to C:\Projects\my_app
```

## التحقق من المشروع المولّد أوفلاين
```powershell
cd C:\Projects\offline_inventory_core
cargo check --offline
cargo clippy --all-targets --offline -- -D warnings
cargo test --offline
```
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use crate::{store_library_model, store_library_model_overwrite, validate_library_model};

fn is_project(path: &Path) -> bool {
    path.join("package.json").is_file()
        && path.join("src-tauri/tauri.conf.json").is_file()
        && path.join("scripts/model-catalog.js").is_file()
}

pub fn catalog_directory(executable: &Path) -> PathBuf {
    let parent = executable.parent().unwrap_or(Path::new("."));
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    // Covers the release binary, dist, and the shortcut copy beside the project.
    for ancestor in parent.ancestors() {
        if is_project(ancestor) { return ancestor.join("assets/user-models"); }
        if let Some(name) = source.file_name() {
            let sibling = ancestor.join(name);
            if is_project(&sibling) { return sibling.join("assets/user-models"); }
        }
    }
    parent.join("model-library")
}

pub fn read_models(directory: &Path) -> Result<(Vec<Value>, Vec<String>), String> {
    if !directory.exists() { return Ok((vec![], vec![])); }
    let mut models = Vec::new();
    let mut warnings = Vec::new();
    for entry in std::fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") { continue; }
        let result = (|| -> Result<Value, String> {
            if entry.metadata().map_err(|e| e.to_string())?.len() > 8_000_000 {
                return Err("Archivo demasiado grande".into());
            }
            let model: Value = serde_json::from_slice(&std::fs::read(&path).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            let id = validate_library_model(&model)?;
            if path.file_stem().and_then(|s| s.to_str()) != Some(&id.to_string()) {
                return Err("Identificador y archivo no coinciden".into());
            }
            Ok(model)
        })();
        match result {
            Ok(model) => models.push(model),
            Err(error) => warnings.push(format!("{}: {}", path.display(), error)),
        }
    }
    Ok((models, warnings))
}

// Idempotent migration: an older local copy must never replace a project model.
pub fn mirror(directory: &Path, model: &Value) -> Result<(), String> {
    let id = validate_library_model(model)?;
    let target = directory.join(format!("{}.json", id));
    if target.exists() {
        let existing: Value = serde_json::from_slice(&std::fs::read(target).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        return if existing == *model { Ok(()) } else {
            Err(format!("El modelo {} tiene otra versión en {}", id, directory.display()))
        };
    }
    store_library_model(directory, model)
}

pub fn load_and_migrate(local: &Path, catalog: &Path) -> Result<Value, String> {
    let (local_models, mut warnings) = read_models(local)?;
    for model in &local_models {
        if let Err(error) = mirror(catalog, model) {
            warnings.push(format!("Se conserva la copia local. No se pudo incorporar al catálogo: {}", error));
        }
    }
    let (catalog_models, catalog_warnings) = match read_models(catalog) {
        Ok(result) => result,
        Err(error) => (vec![], vec![error]),
    };
    warnings.extend(catalog_warnings);
    let mut merged = BTreeMap::new();
    for model in catalog_models.into_iter().chain(local_models) {
        merged.insert(model["num"].as_u64().unwrap(), model);
    }
    let models: Vec<_> = merged.into_iter().rev().map(|(_, model)| model).collect();
    Ok(json!({"models": models, "warnings": warnings, "catalogPath": catalog}))
}

pub fn save(local: &Path, catalog: &Path, model: &Value) -> Result<Value, String> {
    mirror(local, model)?;
    let warnings = match mirror(catalog, model) {
        Ok(()) => vec![],
        Err(error) => vec![format!("Modelo guardado en este equipo, pero no se pudo incorporar al catálogo: {}", error)],
    };
    Ok(json!({"warnings": warnings, "catalogPath": catalog}))
}

pub fn replace(local: &Path, catalog: &Path, model: &Value) -> Result<Value, String> {
    store_library_model_overwrite(local, model)?;
    let warnings = match store_library_model_overwrite(catalog, model) {
        Ok(()) => vec![],
        Err(error) => vec![format!("Modelo guardado en este equipo, pero no se pudo actualizar el catálogo: {}", error)],
    };
    Ok(json!({"warnings": warnings, "catalogPath": catalog}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migration_and_portable_save_preserve_geometry_and_conflicts() {
        let base = std::env::temp_dir().join(format!("catalog-test-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let local = base.join("local");
        let catalog = base.join("assets/user-models");
        let model = json!({"num":1800000000001_u64,"name":"Caja ñ","boardCode":"C3","geometry":{
            "bounds":{"width":120,"height":80},"rootFaceId":1,
            "faces":[{"id":1,"polygon":[{"x":0,"y":0},{"x":120,"y":0},{"x":120,"y":80}]}],
            "hinges":[],"cutSegments":[],"foldSegments":[]}});
        store_library_model(&local, &model).unwrap();
        let loaded = load_and_migrate(&local, &catalog).unwrap();
        assert_eq!(loaded["models"][0], model);
        assert_eq!(loaded["warnings"], json!([]));
        assert!(catalog.join("1800000000001.json").is_file());
        assert_eq!(load_and_migrate(&local, &catalog).unwrap()["models"].as_array().unwrap().len(), 1);
        // A fresh machine reads the portable/repository copy without app data.
        assert_eq!(load_and_migrate(&base.join("empty"), &catalog).unwrap()["models"][0], model);
        let mut changed = model.clone(); changed["name"] = json!("Otra versión");
        assert!(mirror(&catalog, &changed).is_err());
        assert_eq!(read_models(&catalog).unwrap().0[0], model);
        // A failed project write is visible; the local save remains recoverable.
        let blocked = base.join("blocked"); std::fs::write(&blocked, b"file").unwrap();
        assert_eq!(save(&local, &blocked, &model).unwrap()["warnings"].as_array().unwrap().len(), 1);
        assert_eq!(replace(&local, &catalog, &changed).unwrap()["warnings"], json!([]));
        let updated = load_and_migrate(&local, &catalog).unwrap();
        assert_eq!(updated["models"][0], changed);
        assert_eq!(updated["warnings"], json!([]));
        assert_eq!(read_models(&catalog).unwrap().0[0], changed);
        std::fs::remove_dir_all(base).unwrap();
    }
}

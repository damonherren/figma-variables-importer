// Figma Variables Importer — main plugin code

figma.showUI(__html__, { width: 480, height: 560, title: "Variables Importer" });

figma.ui.onmessage = async function (msg) {
  if (msg.type === "import") {
    try {
      var result = await importVariables(msg.data);
      figma.ui.postMessage({ type: "result", success: true,
        created: result.created, updated: result.updated,
        warnings: result.warnings, errors: result.errors });
    } catch (err) {
      figma.ui.postMessage({ type: "result", success: false,
        errors: [String(err)], warnings: [], created: 0, updated: 0 });
    }
  } else if (msg.type === "close") {
    figma.closePlugin();
  }
};

// ─── Color helpers ────────────────────────────────────────────────────────────

function hexToRgba(hex) {
  hex = hex.replace(/^#/, "");
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  if (hex.length === 6) hex = hex + "ff";
  if (hex.length !== 8) return null;
  return {
    r: parseInt(hex.slice(0, 2), 16) / 255,
    g: parseInt(hex.slice(2, 4), 16) / 255,
    b: parseInt(hex.slice(4, 6), 16) / 255,
    a: parseInt(hex.slice(6, 8), 16) / 255
  };
}

function parseCssRgba(str) {
  var m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return null;
  return {
    r: parseFloat(m[1]) / 255,
    g: parseFloat(m[2]) / 255,
    b: parseFloat(m[3]) / 255,
    a: m[4] !== undefined ? parseFloat(m[4]) : 1
  };
}

function parseColor(value) {
  if (typeof value !== "string") return null;
  if (value.charAt(0) === "#") return hexToRgba(value);
  if (value.toLowerCase().indexOf("rgb") === 0) return parseCssRgba(value);
  return null;
}

function isAlias(value) {
  return typeof value === "string" && value.charAt(0) === "{" && value.charAt(value.length - 1) === "}";
}

// ─── Main import ──────────────────────────────────────────────────────────────

async function importVariables(data) {
  var warnings = [];
  var errors = [];
  var created = 0;
  var updated = 0;
  var varMap = {};

  if (!data || !Array.isArray(data.collections)) {
    return { success: false, errors: ["JSON must have a top-level 'collections' array."], warnings: [], created: 0, updated: 0 };
  }

  // Pass 1: create collections, modes, and raw variable values
  for (var c = 0; c < data.collections.length; c++) {
    var colDef = data.collections[c];
    if (!colDef.name) { warnings.push("Skipping unnamed collection."); continue; }

    // Find or create collection
    var allCollections = figma.variables.getLocalVariableCollections();
    var collection = null;
    for (var ci = 0; ci < allCollections.length; ci++) {
      if (allCollections[ci].name === colDef.name) { collection = allCollections[ci]; break; }
    }

    if (colDef.isExtension) {
      // Extended collections cannot be created via the plugin API — they must already exist.
      if (!collection) {
        warnings.push("Extended collection '" + colDef.name + "' not found in this file. Create it in Figma first, then re-import.");
        continue;
      }
    } else {
      if (!collection) {
        collection = figma.variables.createVariableCollection(colDef.name);
        created++;
      }
    }

    if (typeof colDef.hiddenFromPublishing === "boolean") {
      collection.hiddenFromPublishing = colDef.hiddenFromPublishing;
    }

    // Build desired modes list
    var desiredModes = (colDef.modes && colDef.modes.length) ? colDef.modes : ["Value"];

    // Map existing mode names to ids
    var modeMap = {};
    for (var mi = 0; mi < collection.modes.length; mi++) {
      modeMap[collection.modes[mi].name] = collection.modes[mi].modeId;
    }

    // Rename default mode if needed
    if (collection.modes.length > 0) {
      var defaultModeName = collection.modes[0].name;
      var defaultModeId = collection.modes[0].modeId;
      if (!modeMap[desiredModes[0]]) {
        collection.renameMode(defaultModeId, desiredModes[0]);
        modeMap[desiredModes[0]] = defaultModeId;
        delete modeMap[defaultModeName];
      }
    }

    // Add any missing modes
    for (var di = 0; di < desiredModes.length; di++) {
      if (!modeMap[desiredModes[di]]) {
        var newId = collection.addMode(desiredModes[di]);
        modeMap[desiredModes[di]] = newId;
      }
    }

    // Process each variable
    var vars = colDef.variables || [];
    for (var v = 0; v < vars.length; v++) {
      var varDef = vars[v];
      if (!varDef.name) { warnings.push("Unnamed variable, skipping."); continue; }

      // Inherited variables in an extended collection: clear any overrides and move on
      if (varDef.inherited) {
        if (colDef.isExtension) {
          var allVarsForClear = figma.variables.getLocalVariables();
          for (var vc = 0; vc < allVarsForClear.length; vc++) {
            if (allVarsForClear[vc].name === varDef.name && allVarsForClear[vc].variableCollectionId === collection.id) {
              collection.removeOverridesForVariable(allVarsForClear[vc]);
              break;
            }
          }
        }
        continue;
      }

      if (!varDef.type) { warnings.push("Variable '" + varDef.name + "' has no type, skipping."); continue; }

      var type = varDef.type.toUpperCase();
      if (type !== "COLOR" && type !== "FLOAT" && type !== "STRING" && type !== "BOOLEAN") {
        warnings.push("Unknown type '" + varDef.type + "' for '" + varDef.name + "', skipping.");
        continue;
      }

      // Find or create variable
      var allVars = figma.variables.getLocalVariables();
      var variable = null;
      for (var vi = 0; vi < allVars.length; vi++) {
        if (allVars[vi].name === varDef.name && allVars[vi].variableCollectionId === collection.id) {
          variable = allVars[vi]; break;
        }
      }
      if (!variable) {
        variable = figma.variables.createVariable(varDef.name, collection, type);
        created++;
      } else {
        updated++;
      }

      varMap[colDef.name + "::" + varDef.name] = variable;
      varMap[varDef.name] = variable;

      if (typeof varDef.description === "string") {
        variable.description = varDef.description;
      }
      if (Array.isArray(varDef.scopes)) {
        variable.scopes = varDef.scopes;
      }
      if (typeof varDef.hiddenFromPublishing === "boolean") {
        variable.hiddenFromPublishing = varDef.hiddenFromPublishing;
      }

      // Set values (skip aliases for pass 2)
      var valueKeys = Object.keys(varDef.values || {});
      for (var k = 0; k < valueKeys.length; k++) {
        var modeName = valueKeys[k];
        var rawValue = varDef.values[modeName];
        var modeId = modeMap[modeName];
        if (!modeId) { warnings.push("Mode '" + modeName + "' not found for '" + varDef.name + "'."); continue; }
        if (isAlias(rawValue)) continue;

        var value;
        if (type === "COLOR") {
          value = parseColor(rawValue);
          if (!value) { warnings.push("Cannot parse color '" + rawValue + "' for '" + varDef.name + "'."); continue; }
        } else if (type === "FLOAT") {
          value = typeof rawValue === "number" ? rawValue : parseFloat(rawValue);
          if (isNaN(value)) { warnings.push("Cannot parse number '" + rawValue + "' for '" + varDef.name + "'."); continue; }
        } else if (type === "BOOLEAN") {
          value = typeof rawValue === "boolean" ? rawValue : rawValue === "true";
        } else {
          value = String(rawValue);
        }

        variable.setValueForMode(modeId, value);
      }
    }
  }

  // Build a name → library variable map for cross-library alias resolution
  var libraryVarByName = {};
  try {
    var libCollections = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
    for (var lci = 0; lci < libCollections.length; lci++) {
      var libVars = await figma.teamLibrary.getVariablesInLibraryCollectionAsync(libCollections[lci].key);
      for (var lvi = 0; lvi < libVars.length; lvi++) {
        var lv = libVars[lvi];
        libraryVarByName[lv.name] = lv;
        // Also index by last two path segments for fuzzy matching
        var lvParts = lv.name.split("/");
        if (lvParts.length > 1) {
          var shortKey = lvParts.slice(-2).join("/");
          if (!libraryVarByName[shortKey]) libraryVarByName[shortKey] = lv;
        }
      }
    }
  } catch (_) {
    // teamLibrary API not available or no connected libraries — skip
  }

  // Pass 2: resolve aliases
  for (var c2 = 0; c2 < data.collections.length; c2++) {
    var colDef2 = data.collections[c2];
    if (!colDef2.name) continue;

    var allCollections2 = figma.variables.getLocalVariableCollections();
    var collection2 = null;
    for (var ci2 = 0; ci2 < allCollections2.length; ci2++) {
      if (allCollections2[ci2].name === colDef2.name) { collection2 = allCollections2[ci2]; break; }
    }
    if (!collection2) continue;

    var modeMap2 = {};
    for (var mi2 = 0; mi2 < collection2.modes.length; mi2++) {
      modeMap2[collection2.modes[mi2].name] = collection2.modes[mi2].modeId;
    }

    var vars2 = colDef2.variables || [];
    for (var v2 = 0; v2 < vars2.length; v2++) {
      var varDef2 = vars2[v2];
      if (!varDef2.name) continue;

      var allVars2 = figma.variables.getLocalVariables();
      var variable2 = null;
      for (var vi2 = 0; vi2 < allVars2.length; vi2++) {
        if (allVars2[vi2].name === varDef2.name && allVars2[vi2].variableCollectionId === collection2.id) {
          variable2 = allVars2[vi2]; break;
        }
      }
      if (!variable2) continue;

      var valueKeys2 = Object.keys(varDef2.values || {});
      for (var k2 = 0; k2 < valueKeys2.length; k2++) {
        var modeName2 = valueKeys2[k2];
        var rawValue2 = varDef2.values[modeName2];
        if (!isAlias(rawValue2)) continue;

        var modeId2 = modeMap2[modeName2];
        if (!modeId2) continue;

        var path = rawValue2.slice(1, -1);
        var parts = path.split("/");
        var target = varMap[path] || varMap[parts.slice(-2).join("/")] || varMap[parts[parts.length - 1]];
        if (!target) {
          // Try importing from a connected library
          var libVar = libraryVarByName[path]
            || libraryVarByName[parts.slice(-2).join("/")]
            || libraryVarByName[parts[parts.length - 1]];
          if (libVar) {
            try {
              target = await figma.variables.importVariableByKeyAsync(libVar.key);
            } catch (_) {}
          }
        }
        if (!target) {
          warnings.push("Alias '" + rawValue2 + "' in '" + varDef2.name + "' could not be resolved, skipping.");
          continue;
        }

        variable2.setValueForMode(modeId2, { type: "VARIABLE_ALIAS", id: target.id });
      }
    }
  }

  return { created: created, updated: updated, warnings: warnings, errors: errors };
}

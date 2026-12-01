/* Reviewed, non-executed public Pi 1.7.0 source-shape fixture. No SDK import. */
const fs = require('node:fs');
const path = require('node:path');
const rpcModel = "            case \"set_model\": {\n                const models = session.modelRuntime.getAvailableSnapshot();\n                const model = models.find((m) => m.provider === command.provider && m.id === command.modelId);\n                if (!model) {\n                    return error(id, \"set_model\", `Model not found: ${command.provider}/${command.modelId}`);\n                }\n                await session.setModel(model);\n                return success(id, \"set_model\", model);\n            }";
const rpcThinking = "            case \"set_thinking_level\": {\n                session.setThinkingLevel(command.level);\n                return success(id, \"set_thinking_level\");\n            }";
const model = "    async setModel(model, options = {}) {\n        if (!(await this._modelRuntime.checkAuth(model.provider))) {\n            throw new Error(`No API key for ${model.provider}/${model.id}`);\n        }\n        const previousModel = this.model;\n        const thinkingLevel = this._getThinkingLevelForModelSwitch(model);\n        this.agent.state.model = model;\n        this.sessionManager.appendModelChange(model.provider, model.id);\n        if (options.persist) {\n            this.settingsManager.setDefaultModelAndProvider(model.provider, model.id);\n            this._addPersistedDefaultToNonEmptyScope(model);\n        }\n        // Apply thinking level for the new model.\n        // Per-model thinking level overrides take priority over the global default.\n        // Model persistence does not implicitly rewrite the global thinking default.\n        this.setThinkingLevel(thinkingLevel);\n        await this._emitModelSelect(model, previousModel, \"set\");\n    }";
const thinking = "    setThinkingLevel(level, options = {}) {\n        const availableLevels = this.getAvailableThinkingLevels();\n        const effectiveLevel = availableLevels.includes(level) ? level : this._clampThinkingLevel(level, availableLevels);\n        // Only persist if actually changing\n        const previousLevel = this.agent.state.thinkingLevel;\n        const isChanging = effectiveLevel !== previousLevel;\n        this.agent.state.thinkingLevel = effectiveLevel;\n        if (options.persist) {\n            this.settingsManager.setDefaultThinkingLevel(level);\n        }\n        if (isChanging) {\n            this.sessionManager.appendThinkingLevelChange(effectiveLevel);\n            this._emit({ type: \"thinking_level_changed\", level: effectiveLevel });\n            void this._extensionRunner.emit({\n                type: \"thinking_level_select\",\n                level: effectiveLevel,\n                previousLevel,\n            });\n        }\n    }";
const sources = { rpc: `${rpcModel}\n${rpcThinking}\n`, agent: `${model}\n${thinking}\n` };
function writeModelContract(root, overrides = {}) {
  const rpc = path.join(root, 'dist', 'modes', 'rpc', 'rpc-mode.js');
  const agent = path.join(root, 'dist', 'core', 'agent-session.js');
  fs.mkdirSync(path.dirname(rpc), { recursive: true });
  fs.mkdirSync(path.dirname(agent), { recursive: true });
  fs.writeFileSync(rpc, overrides.rpc ?? sources.rpc);
  fs.writeFileSync(agent, overrides.agent ?? sources.agent);
  return { rpc, agent };
}
module.exports = { writeModelContract, sources, rpcModel, rpcThinking, model, thinking };

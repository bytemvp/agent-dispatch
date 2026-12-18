local ui = require("@herdr/ui")

return herdr.mod({
  watch = { "agents", "focus" },
  init = function()
    return { expanded = true }
  end,
  update = function(state, msg)
    if msg == "toggle_details" or msg == "command:toggle_details" then
      state.expanded = not state.expanded
    end
    return state
  end,
  view = function(state, app)
    local working = app.agents.working or {}
    local blocked = app.agents.blocked or {}
    local done = app.agents.done or {}
    local total = #(app.agents.all or {})

    local header = ui.row({ gap = "small", align = "center" })
    table.insert(header, ui.text({ text = "Dispatch", weight = "bold", size = "small" }))

    if #working > 0 then
      table.insert(header, ui.badge({ text = #working .. " running", tone = "accent" }))
    end
    if #blocked > 0 then
      table.insert(header, ui.badge({ text = #blocked .. " waiting", tone = "attention" }))
    end
    if #working == 0 and #blocked == 0 then
      table.insert(header, ui.badge({ text = total .. " agents", tone = "muted" }))
    end

    if not state.expanded then
      table.insert(header, ui.button({ label = "Details", msg = "toggle_details" }))
      return header
    end

    local root = ui.column({ gap = "small", align = "stretch" })
    table.insert(root, header)

    if app.focus and app.focus.name then
      table.insert(root, ui.text({ text = "Workspace: " .. app.focus.name, tone = "muted", size = "small", truncate = true }))
    end

    if #working > 0 or #blocked > 0 or #done > 0 then
      local list = ui.list({})
      for _, agent in working do
        local row = ui.row({ gap = "small", align = "center" })
        table.insert(row, ui.badge({ text = "run", tone = "accent" }))
        table.insert(row, ui.text({ text = agent.name or agent.id, size = "small", truncate = true }))
        table.insert(list, row)
      end
      for _, agent in blocked do
        local row = ui.row({ gap = "small", align = "center" })
        table.insert(row, ui.badge({ text = "wait", tone = "attention" }))
        table.insert(row, ui.text({ text = agent.name or agent.id, size = "small", truncate = true }))
        table.insert(list, row)
      end
      for _, agent in done do
        local row = ui.row({ gap = "small", align = "center" })
        table.insert(row, ui.badge({ text = "done", tone = "success" }))
        table.insert(row, ui.text({ text = agent.name or agent.id, size = "small", truncate = true }))
        table.insert(list, row)
      end
      table.insert(root, list)
    else
      table.insert(root, ui.text({ text = "No active agents", tone = "muted", size = "small" }))
    end

    table.insert(root, ui.button({ label = "Compact", msg = "toggle_details" }))
    return root
  end,
})

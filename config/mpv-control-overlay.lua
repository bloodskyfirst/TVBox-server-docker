local assdraw = require("mp.assdraw")
local options = require("mp.options")

local HIDE_DELAY_SECONDS = 3
local NATURAL_EOF_EXIT_CODE = 21
local overlay_visible = false
local hide_timer = nil
local script_options = {
  live = "auto"
}

options.read_options(script_options, "baotvbox")

local function clamp(value, min_value, max_value)
  if value < min_value then
    return min_value
  end
  if value > max_value then
    return max_value
  end
  return value
end

local function ass_escape(value)
  return tostring(value or ""):gsub("\\", "\\\\"):gsub("{", "\\{"):gsub("}", "\\}")
end

local function format_time(seconds)
  local safe_seconds = math.max(0, math.floor(tonumber(seconds) or 0))
  local hours = math.floor(safe_seconds / 3600)
  local minutes = math.floor((safe_seconds % 3600) / 60)
  local rest_seconds = safe_seconds % 60
  if hours > 0 then
    return string.format("%d:%02d:%02d", hours, minutes, rest_seconds)
  end
  return string.format("%02d:%02d", minutes, rest_seconds)
end

local function is_live_stream(duration)
  if script_options.live == "yes" or script_options.live == "true" then
    return true
  end
  if script_options.live == "no" or script_options.live == "false" then
    return false
  end

  local safe_duration = tonumber(duration) or 0
  local path = mp.get_property("path", "")
  -- 老版本入口没有显式直播标记时，保留保守回退，避免直播 HLS 继续画动态 VOD 进度。
  return safe_duration <= 0 or (path:lower():find(".m3u8", 1, true) ~= nil and safe_duration < 120)
end

local function append_rect(ass, x1, y1, x2, y2, color, alpha)
  ass:new_event()
  ass:append(string.format("{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H%s&\\alpha&H%s&}", color, alpha))
  ass:draw_start()
  ass:rect_cw(x1, y1, x2, y2)
  ass:draw_stop()
end

local function append_text(ass, x, y, size, color, text, alpha)
  ass:new_event()
  ass:append(
    string.format(
      "{\\an7\\pos(%d,%d)\\bord0\\shad0\\fs%d\\fnNoto Sans CJK SC\\b1\\1c&H%s&\\alpha&H%s&}%s",
      x,
      y,
      size,
      color,
      alpha or "00",
      ass_escape(text)
    )
  )
end

local function scaled(value, scale)
  return math.floor(value * scale + 0.5)
end

local function render_overlay()
  if not overlay_visible then
    mp.set_osd_ass(0, 0, "")
    return
  end

  local width, height = mp.get_osd_size()
  if not width or not height or width <= 0 or height <= 0 then
    return
  end

  -- 以 1080p 为基准缩放文字和控件，1440p 显示器上保持电视距离可读。
  local ui_scale = clamp(height / 1080, 1, 1.28)
  local margin = math.max(scaled(34, ui_scale), math.floor(width * 0.035))
  local panel_height = math.max(scaled(88, ui_scale), math.floor(height * 0.105))
  local panel_top = height - panel_height
  local title_y = panel_top + scaled(18, ui_scale)
  local status_y = title_y + scaled(31, ui_scale)
  local progress_y = height - scaled(36, ui_scale)
  local help_y = height - scaled(28, ui_scale)
  local track_x1 = margin
  local track_x2 = width - margin
  local track_width = math.max(1, track_x2 - track_x1)
  local track_height = math.max(3, scaled(3, ui_scale))
  local title_size = scaled(23, ui_scale)
  local status_size = scaled(16, ui_scale)
  local help_size = scaled(15, ui_scale)

  local position = tonumber(mp.get_property_number("time-pos", 0)) or 0
  local duration = tonumber(mp.get_property_number("duration", 0)) or 0
  local is_live = is_live_stream(duration)
  local volume = tonumber(mp.get_property_number("volume", 100)) or 100
  local paused = mp.get_property_bool("pause", false)
  local title = mp.get_property("media-title", "BaoTvBox")
  local status = paused and "已暂停" or "播放中"
  local progress_ratio = duration > 0 and clamp(position / duration, 0, 1) or 0
  local fill_x2 = track_x1 + math.floor(track_width * progress_ratio)
  local time_label = duration > 0 and string.format("%s / %s", format_time(position), format_time(duration)) or format_time(position)
  local help_label = is_live and string.format("直播中    音量 %d%%    ESC 返回", math.floor(volume + 0.5))
    or string.format("空格/回车 暂停    ← -10s    → +30s    ↑↓ 音量 %d%%    ESC 返回", math.floor(volume + 0.5))

  local ass = assdraw.ass_new()
  append_rect(ass, 0, panel_top, width, height, "0F0A08", "34")
  append_text(ass, margin, title_y, title_size, "FFFFFF", title, "00")
  append_text(ass, margin, status_y, status_size, is_live and "9FFFD7" or "D5B09F", status, "00")

  if not is_live then
    append_rect(ass, track_x1, progress_y, track_x2, progress_y + track_height, "443631", "08")
    append_rect(ass, track_x1, progress_y, math.max(track_x1 + track_height, fill_x2), progress_y + track_height, "5CE7FF", "00")
    append_text(ass, width - margin - scaled(250, ui_scale), status_y, status_size, "FFFFFF", time_label, "00")
  end

  append_text(ass, margin, help_y, help_size, "C7B09F", help_label, "00")

  mp.set_osd_ass(width, height, ass.text)
end

local function hide_overlay()
  overlay_visible = false
  render_overlay()
end

local function show_overlay()
  overlay_visible = true
  render_overlay()
  if hide_timer then
    hide_timer:kill()
  end
  hide_timer = mp.add_timeout(HIDE_DELAY_SECONDS, hide_overlay)
end

mp.add_forced_key_binding("MOUSE_MOVE", "baotvbox-control-overlay-mouse", show_overlay)
mp.register_event("file-loaded", show_overlay)
mp.register_event("seek", show_overlay)
mp.register_event("playback-restart", show_overlay)
mp.register_event("end-file", function(event)
  if event and event.reason == "eof" then
    mp.commandv("quit", NATURAL_EOF_EXIT_CODE)
  end
end)
mp.observe_property("pause", "bool", show_overlay)
mp.observe_property("volume", "number", show_overlay)
mp.observe_property("time-pos", "number", function()
  if overlay_visible and not is_live_stream(mp.get_property_number("duration", 0)) then
    render_overlay()
  end
end)
mp.observe_property("duration", "number", function()
  if overlay_visible then
    render_overlay()
  end
end)

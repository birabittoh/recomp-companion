/* ReXGlue SDK glue for rcomp: achievements, frame capture, pairing dialog,
 * screenshot binds. Drive it from a host app or from an IModPlugin:
 *
 *   rcomp::rexglue::Options o;
 *   o.server_url = "https://companion.example.com";
 *   o.game_id = "nocturne";
 *   o.data_dir = (user_dir / "companion").string();
 *   companion = std::make_unique<rcomp::rexglue::Companion>(o);
 *   // OnCreateDialogs(drawer), OnModuleLaunched(runtime), OnFrame() per frame,
 *   // OnShutdown().
 */
#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace rex {
class Runtime;
namespace ui {
class ImGuiDrawer;
}
}  // namespace rex

namespace rcomp::rexglue {

// RGBA8 (or R8G8B8X8) pixels. `rgba` may point into `storage` or into memory
// the host keeps valid until the capture function returns. A negative stride
// means bottom-up rows (see rcomp.h).
struct CapturedFrame {
  const uint8_t* rgba = nullptr;
  int width = 0;
  int height = 0;
  int stride = 0;
  std::vector<uint8_t> storage;
};
using CaptureFn = std::function<bool(CapturedFrame& out)>;

struct Options {
  std::string server_url;
  std::string game_id;
  std::string game_version;
  std::string platform;     // empty: derived from the build target
  std::string device_name;  // empty: hostname
  std::string data_dir;     // empty: no persistence

  // The SDK's bind registry takes one key per bind (no modifier chords), so
  // the dialog toggle defaults to its own key. An empty string skips a bind.
  std::string bind_screenshot_key = "F12";
  std::string bind_screenshot_pad = "Back+RB";  // View + right bumper
  std::string bind_dialog_key = "F11";

  // Replaces the presenter capture, for hosts with their own renderer. Called
  // from OnFrame, on the thread that may touch the renderer.
  CaptureFn capture;

  // Opens a URL in the system browser. Default: SDL_OpenURL when available.
  std::function<void(const std::string&)> open_url;

  // Optional log sink (levels follow RCOMP_LOG_*). Default: discarded.
  std::function<void(int level, const char* msg)> log;

  bool auto_screenshots = true;  // shoot on achievement unlock
  // Diffs the unlocked set from OnFrame, for hosts whose unlock callback does
  // not fire on every path. The first poll is a baseline and never shoots.
  bool poll_achievements = true;
  double achievement_poll_hz = 2.0;
};

class Companion {
 public:
  explicit Companion(Options options);
  ~Companion();
  Companion(const Companion&) = delete;
  Companion& operator=(const Companion&) = delete;

  // Mirror rex::system::IModPlugin.
  void OnCreateDialogs(rex::ui::ImGuiDrawer* drawer);
  void OnModuleLaunched(rex::Runtime* runtime);
  void OnFrame();
  void OnShutdown();

  // Call after the guest loads a save so unlocks restored by it are taken as
  // the new baseline instead of being screenshotted as new.
  void ResetAchievementBaseline();

  void ToggleDialog();
  void RequestManualScreenshot();

  struct Impl;  // opaque; public so the dialog can name it

 private:
  std::unique_ptr<Impl> impl_;
};

}  // namespace rcomp::rexglue

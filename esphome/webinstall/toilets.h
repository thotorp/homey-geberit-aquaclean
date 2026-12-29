#pragma once

// The toilets the board hears, for the row "Proxy Toilets" on its own page: a help when
// looking for a good place for the board. base.yaml hands every advertisement to heard()
// and asks line() for the text every ten seconds.
//
// Only the standard library, so that the list can be tested on a computer.

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <string>
#include <vector>

namespace aquaclean {

// The same rule as in the Homey app (drivers/mera_comfort/driver.js): the name, or the
// service the toilet advertises. A bridge board advertises just like a toilet, so it is
// on the list too.
inline bool is_toilet(std::string name, bool has_service) {
  if (has_service) return true;
  std::transform(name.begin(), name.end(), name.begin(), [](unsigned char c) { return std::tolower(c); });
  return name.find("geberit") != std::string::npos || name.find("ac pro") != std::string::npos ||
         name.find("aquaclean") != std::string::npos;
}

class Toilets {
 public:
  // The address tells two toilets apart: they all have the same name.
  void heard(const std::string &name, const std::string &address, int rssi, uint32_t now) {
    Toilet *found = nullptr;
    for (auto &toilet : this->toilets_) {
      if (toilet.address == address) found = &toilet;
    }
    if (found == nullptr) {
      if (this->toilets_.size() < MOST) {
        this->toilets_.push_back({});
        found = &this->toilets_.back();
      } else {
        found = &*std::max_element(this->toilets_.begin(), this->toilets_.end(),
                                   [now](const Toilet &a, const Toilet &b) { return now - a.at < now - b.at; });
        *found = {};
      }
      found->address = address;
    }
    // The name comes in a packet of its own, so many of them have none.
    if (!name.empty()) found->name = name;
    found->rssi = rssi;
    found->at = now;
  }

  // One line for all, as a text sensor has one value: "Geberit AC PRO -74 dBm, 18s ago
  // (F9:...) | ...". A toilet is silent while the proxy is connected to it, so that one is
  // "connected now" and not something last heard an hour ago. connected: its address, or
  // empty. web_server.js draws and translates this; it has to know every form of it.
  std::string line(const std::string &connected, uint32_t now) {
    std::string out;
    bool listed = connected.empty();
    for (auto &toilet : this->toilets_) {
      std::string part = toilet.name.empty() ? std::string("AquaClean") : toilet.name;
      if (toilet.address == connected) {
        listed = true;
        toilet.at = now;
        part += ", connected now";
      } else {
        part += " " + std::to_string(toilet.rssi) + " dBm, " + age((now - toilet.at) / 1000) + " ago";
      }
      add(out, part + " (" + toilet.address + ")");
    }
    // After a restart the board can be connected before it has heard anything.
    if (!listed) add(out, "AquaClean, connected now (" + connected + ")");
    return out.empty() ? "No toilet heard yet" : out;
  }

 protected:
  struct Toilet {
    std::string name, address;
    int rssi{0};
    uint32_t at{0};
  };

  static constexpr size_t MOST = 4;
  // A text sensor on the page holds 255 characters.
  static constexpr size_t LONGEST = 250;

  static std::string age(uint32_t seconds) {
    if (seconds < 90) return std::to_string(seconds) + "s";
    if (seconds < 5400) return std::to_string(seconds / 60) + "m";
    return std::to_string(seconds / 3600) + "h";
  }

  static void add(std::string &out, const std::string &part) {
    if (out.size() + part.size() + 3 > LONGEST) return;
    if (!out.empty()) out += " | ";
    out += part;
  }

  std::vector<Toilet> toilets_;
};

// The only one. The advertisement trigger and the text sensor both use it.
inline Toilets &toilets() {
  static Toilets all;
  return all;
}

}  // namespace aquaclean

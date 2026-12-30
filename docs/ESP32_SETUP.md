# Setting up the ESP32 Bluetooth proxy

This app does not use Homey's own Bluetooth radio. It talks to the toilet
through a small ESP32 board running [ESPHome](https://esphome.io) as a
Bluetooth proxy, placed near the toilet. This guide takes you from a bare
board to a working proxy the app can connect to.

There are two ways to put the firmware on the board:

- **[Option A: From your browser](#option-a-from-your-browser-recommended)** (recommended).
  The firmware is ready made. Nothing to install, no command line. It takes a few minutes,
  and Homey can update the board later.
- **[Option B: Build it yourself](#option-b-build-it-yourself-with-esphome)**. For people who
  use ESPHome, or want to change the configuration. You update the board yourself.

Start with [What you need](#what-you-need).

---

## What you need

- **An ESP32 board.** A **C3 or C6** is the most reliable choice; classic ESP32
  boards (WROOM) work but have shown intermittent BLE disconnects
  ([jens62#48](https://github.com/jens62/geberit-aquaclean/issues/48)). C3, C6,
  S3 and classic are all supported by the browser installer.
- **A USB cable that carries data, not just power.** This is the single most
  common first mistake: many charging cables have no data wires, and the board
  simply never appears on the computer. If nothing shows up, try another cable
  before anything else.
- **A computer** (Windows, macOS or Linux). Option A needs **Chrome or Edge**; Safari and
  Firefox cannot talk to USB devices.
- **Your 2.4 GHz WiFi name and password.** The ESP32 does not do 5 GHz.

You do **not** need Home Assistant.

---

## Option A: From your browser (recommended)

1. Open **[the installer page](https://thotorp.github.io/homey-geberit-aquaclean/)** in
   **Chrome or Edge** on the computer.
2. Plug the board into the computer with the USB cable.
3. Press the install button on the page, and choose the port of the board. If no port
   shows up, see [Troubleshooting](#troubleshooting).
4. Wait until the installation is finished, and enter your WiFi name and password when
   the page asks for them.
5. Move the board to its place near the toilet, on any USB charger.

Then go on to [Enter the proxy in Homey](#enter-the-proxy-in-homey). Later versions are
installed from Homey: the repair screen of the device, **Firmware update**.

---

## Option B: Build it yourself with ESPHome

Here you compile the configuration yourself, with your WiFi built in. If option A worked,
you do not need any of this.

### The short version

For people who already have ESPHome:

1. Put `wifi_ssid` and `wifi_password` in your `secrets.yaml`.
2. Change the `ap:` password in the config from `CHANGE-ME`.
3. Flash [`geberit-aquaclean-proxy.yaml`](../esphome/geberit-aquaclean-proxy.yaml)
   over USB the first time, OTA after that.
4. Find the board's IP address and enter it in the Homey app.

Everyone else, follow the steps below.

### Step 1: Install ESPHome

ESPHome is the tool that compiles the configuration and flashes it onto the
board. This configuration bakes your WiFi details in when it is compiled, so
this step has to happen once no matter which operating system you use, and no
matter how you flash later. Pick the section for your computer.

#### Windows

1. Install **Python** from [python.org](https://www.python.org/downloads/). On
   the first screen of the installer, tick **"Add python.exe to PATH"** before
   clicking Install. This one checkbox is what lets the next command work.
2. Open **PowerShell** (Start menu, type "PowerShell") and run:

   ```powershell
   pip install esphome
   ```

3. You will also need a USB driver so the board shows up. Most generic ESP32-C3
   boards use a **CH340** chip; some use **CP210x**. Search for the exact name
   plus "driver", install it, and reboot if asked. If you are not sure which
   one, install CH340 first, it is the more common of the two.

#### macOS

The cleanest path uses [Homebrew](https://brew.sh):

```bash
brew install esphome
```

If you do not have Homebrew, install it with the one-line command on that
page first, or use `pip3 install esphome` with the Python that ships with
macOS.

Modern macOS recognises most boards with no driver at all. If a board with a
**CH340** chip is not detected on an older macOS, install the CH340 driver for
Mac; **CP210x** boards may need Silicon Labs' driver.

#### Without installing ESPHome

You can skip installing ESPHome on your own machine in two ways:

- **Docker:** `docker run` the official `esphome/esphome` image, mounting the
  folder with the configuration. Works the same on Windows and Mac.
- **Someone else compiles for you:** ESPHome produces a single firmware file
  (`.factory.bin`). Anyone running ESPHome can build it from the configuration
  plus your `secrets.yaml` and send you that file, which you then flash from a
  browser (see [Step 3](#step-3-flash-the-board-the-first-time-over-usb)). You
  still choose your own WiFi details; they just do the compile.

### Step 2: Get the configuration and your secrets

1. Download [`geberit-aquaclean-proxy.yaml`](../esphome/geberit-aquaclean-proxy.yaml)
   into an empty folder.
2. In the **same folder**, create a file called `secrets.yaml` with your WiFi
   details:

   ```yaml
   wifi_ssid: "Your WiFi name"
   wifi_password: "Your WiFi password"
   ```

3. Open `geberit-aquaclean-proxy.yaml` and change one line, the fallback
   access point password:

   ```yaml
   ap:
     ssid: AquaClean Proxy Fallback
     password: "CHANGE-ME"      # <- change this to anything you like
   ```

   This fallback network is a rescue path: if the WiFi password is ever wrong,
   the board brings up its own network instead of vanishing, and you can still
   reach it. Give it a real password so nobody else can.

That is the only editing required. Everything else in the file is tuned and
commented, and is best left alone.

### Step 3: Flash the board (the first time, over USB)

The first flash always goes over the USB cable. After that the board updates
itself wirelessly, and the cable is never needed again. There are two ways to
do the first flash; both start by plugging the board in.

#### With the command line (Windows PowerShell or macOS Terminal)

From the folder with `geberit-aquaclean-proxy.yaml` and `secrets.yaml`:

```bash
esphome run geberit-aquaclean-proxy.yaml
```

ESPHome compiles the firmware (the first build takes a few minutes) and then
asks where to install it. Choose the **serial / USB port**, not "Over the
Air". There is nothing on the board yet to update wirelessly.

- On **Windows** the port looks like `COM5`.
- On **macOS** it looks like `/dev/cu.usbserial-...` or `/dev/cu.wchusbserial-...`.

Watch the log. When it connects to WiFi and prints an IP address, the proxy is
running. Stop the log with `Ctrl+C`; the board keeps running on its own. Next
time you run `esphome run`, pick the OTA option and leave the cable out.

#### With web.esphome.io (Chrome or Edge)

Good if you would rather click than type. It needs the compiled firmware file
first, so do this once on the command line (or have someone send you the file):

```bash
esphome compile geberit-aquaclean-proxy.yaml
```

ESPHome prints the path to a file ending in `.factory.bin`. Then:

1. Open **[web.esphome.io](https://web.esphome.io)** in **Chrome or Edge**
   (Safari and Firefox cannot talk to USB serial devices, so they will not
   work here).
2. Plug in the board, click **Connect**, and pick the port.
3. Choose **Install** and select the `.factory.bin` file.

The browser only does the first USB flash; the WiFi details and every future
update come from the configuration you compiled, not from the browser.

A build you compiled yourself cannot be updated from Homey.

---

## Enter the proxy in Homey

The board needs a fixed address so the app can always find it.

1. **Reserve an IP for it in your router.** In the router's DHCP settings,
   find `geberit-aquaclean-proxy` and give it a permanent (reserved) address.
   This is worth doing: without it the address can change and the app loses
   the proxy.
2. Note that address. If you did not catch it from the flashing log, it is in
   the router's list of connected devices, or via the name
   `geberit-aquaclean-proxy.local` if your network resolves mDNS.
3. In Homey: open the **Geberit AquaClean** app settings and enter the IP
   address. The port is **6053** and does not normally need changing. A test
   button confirms the connection before you save.
4. Add the device. Pairing scans through the proxy and lists any AquaClean it
   sees.

---

## Placement matters more than anything else

Bluetooth range is the most common source of trouble, and the geometry is
unkind: the signal is weakest exactly when someone is sitting on the toilet,
which is when the app is used.

- Place the ESP32 **within a few metres of the toilet, with clear line of
  sight.** A wall, and especially a person, between the board and the toilet
  costs a lot of signal (a human body is worth about 13 dB on its own).
- Aim for a signal (RSSI) **better than −80 dBm**. The app shows this on the
  device page as **Bluetooth signal**. Connections start failing around
  −87 dBm.
- If the signal is marginal, moving the board even half a metre, or raising it
  off the floor, often makes the difference.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| The board never appears when flashing over USB | Wrong cable (charge-only), or a missing USB-serial driver on Windows. Try a known data cable first, then install CH340 / CP210x drivers. |
| The port is listed but flashing will not start | The board is not in download mode. Hold **BOOT** (sometimes **IO9**), tap **RESET** (or plug the USB in while holding BOOT), release BOOT, then flash. Many C3 boards auto-enter and never need this. |
| WiFi will not connect | 5 GHz network (the ESP32 is 2.4 GHz only), or a typo in `secrets.yaml`. The board falls back to its own `AquaClean Proxy Fallback` network so you can still reach it. |
| Homey cannot reach the proxy | Wrong IP, or the address changed. Reserve the IP in the router, and check the port is 6053. |
| The toilet pairs but readings time out | On a C3 this is usually low memory. The device page in ESPHome shows **Proxy Max Free Block**; below about 25 KB, GATT reads fail while the connection itself looks fine. Do not enable `web_server` on a C3 unless that number stays above 40 KB. |
| BLE connects, then disconnects every few seconds | Same low-memory symptom as above, or a stale Bluetooth cache. Restart the proxy first; if that does not help, press **Clear Bluetooth Cache**, which wipes the cache a plain restart cannot. On browser-flashed firmware that button is a full factory reset and also erases the WiFi, so you then have to give the board a network again: over USB, or from version 1.3 on its own network, **AquaClean Proxy Setup**. |
| It worked, then stopped | The app restarts the proxy on its own after repeated failures, using the restart button in the config. Keep that button in the configuration, or it cannot recover by itself. |
| Random BLE disconnects on a classic ESP32 | The classic ESP32 BLE stack can drop the link intermittently (reason 0x08), independent of this toilet or app ([jens62#48](https://github.com/jens62/geberit-aquaclean/issues/48)). A C3 or C6 board avoids it. Also make sure no stray `esphome logs` / `homey app run` sessions are holding the proxy's Native API connections. |

---

## Why two buttons must stay in the config

The configuration defines two buttons, **Restart AquaClean Proxy** and
**Clear Bluetooth Cache**. When a connection wedges the Homey app presses
**Restart AquaClean Proxy** itself, and escalates to a full transport reset if
restarting does not help. This is how the app heals a stuck proxy without you
having to do anything. If you trim the configuration, leave the restart button
in place.

**Clear Bluetooth Cache** is a `factory_reset`, so the app never presses it on
its own: on firmware flashed from the browser installer the WiFi credentials
live in the ESP32's preferences (set over WiFi setup), and a factory reset
erases them, which would drop the proxy off the network until you give it a network
again, over USB or, from version 1.3, on its own network (**AquaClean Proxy Setup**). It stays a manual button you press knowingly, from the device
settings in Homey or from the proxy's own web page. On advanced-YAML
installations where WiFi is compiled into the firmware this is harmless, but the
button behaves the same way everywhere.

---

## Security: the proxy trusts your LAN

The proxy's ESPHome native API (the connection Homey uses, TCP port 6053) is
intentionally plaintext and unauthenticated, and the browser-installer firmware
also serves an unauthenticated web page with **Restart** and **Clear Bluetooth
Cache** (factory reset) controls on port 80. From version 1.1 it can also install an
update from this project's GitHub page, and from 1.2 a file you upload there. There is no
password on any of it.

From version 1.3 the board also opens a Wi-Fi network of its own, **AquaClean Proxy Setup**,
when it has not reached the saved one for 3 minutes, and closes it when it is back. If the
page for choosing a network does not open by itself, go to `http://192.168.4.1/wifi`. That
network has no password either, so while it is open, anyone near the board can choose another
Wi-Fi network for it, or use the same web page.

The practical consequence: any other device on the same network can reach the
proxy, read its Bluetooth traffic, restart it, or factory-reset it. That is an
acceptable tradeoff on a trusted home network, which is what this is designed
for, but it is a real one. If your LAN is shared with guests or untrusted
devices, put the proxy (and ideally the toilet's Bluetooth range) on an isolated
VLAN or IoT network. An API encryption key is not an option for the proxy: the
app's proxy client speaks the native API without encryption only, and the proxy
test in pairing and in the app settings says so when it meets a node that has a
key. A `web_server` password is fine, since the app does not use that page.

---

## Sources and credit

The proxy configuration is based on the work in
[jens62/geberit-aquaclean](https://github.com/jens62/geberit-aquaclean)
(`esphome/aquaclean-proxy-c3.yaml`), adapted and re-tuned for this app. The
memory and BLE tuning notes come from testing against a live Mera Comfort; see
the comments in the configuration file and [PROTOCOL.md](PROTOCOL.md) for the
detail.

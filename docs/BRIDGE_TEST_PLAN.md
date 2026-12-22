# Bridge driver: what to check on real hardware

The "ESP32-S3 bridge" device type was built from the source of the
[bridge firmware by barloew](https://github.com/barloew/geberit-aquaclean-bridge-for-esp)
and is covered by tests against a simulated bridge. It has had one run against a real
board, on 2026-12-22: what that run showed is at the end, under
[Results of the first hardware run](BRIDGE_TEST_PLAN.md#11-results-of-the-first-hardware-run-2026-12-22).
Most of this list is still open. It is the list of things that only a real bridge and
a real toilet can confirm, in the order you meet them, each with what the app log or
the screen should show.

Run the app with `homey app run` while testing: an app installed from the Test channel
shows no log. The repair screen of the device (device settings, **Repair**) shows the
most important results without the log: **Status** has the rows "Entities recognized"
and "Bridge time zone".

If something differs from what is written here, note the log lines around it and the
firmware version of the bridge (Status, "Bridge firmware"), and open an issue.

The proxy device type has its own list in
[PROTOCOL.md](PROTOCOL.md#what-to-check-on-a-real-mera-comfort).

## 1. Pairing and key errors

1. **Discovery.** Add device, AquaClean (ESP32-S3 bridge). The bridge should be listed
   by itself within a few seconds. Log: `discovery:` lines only when something went
   wrong. If Homey's own mDNS knows nothing, the app scans by itself and still lists it.
2. **Links open once.** Tap "Open the firmware installer" in the guide, go on to the
   connect view and tap its link as well. Each tap opens one popup, not two.
3. **Right key.** Paste the key from the bridge's `/setup` page. Log: the lines
   `pairing: ---- bridge session summary ----` and after it the node name, firmware
   project and version, the sub-devices and `matched: N of M`.
4. **Wrong key.** Change one character of the key. Expected on screen: "The bridge
   rejected the API encryption key. Copy the key from the bridge's /setup page again."
   Which words a real bridge produces for a wrong key is the open point: if the screen
   says "The bridge closed the connection before it was ready" or "Timed out waiting for
   the bridge to answer" instead, note it.
5. **Malformed key.** Enter `abc`. Expected: "The API encryption key is not valid ...".
   Nothing is sent to the bridge.
6. **No key on an encrypted bridge, and a key on a plaintext build.** Expected: "The
   bridge requires an API encryption key ..." and "The bridge does not use encryption
   ..." respectively.
7. **Not a bridge.** Point the pairing at the address of an ESPHome Bluetooth proxy.
   Expected: the message that it is a proxy and belongs to the other device type.

## 2. Session summary and values

1. **Summary.** When the device connects, the log has `---- bridge session summary ----`
   with `entities listed: N`, `matched: N of M capabilities that take an entity` and
   the entities without a capability. On the web installer image nothing of the
   firmware's own should be unmatched except what this app deliberately leaves out
   (demo mode, "Show IRK", the Home Assistant device link, a few diagnostics).
2. **Other firmware languages.** Flash the bridge in a language other than English.
   The matched count should be the same, with most matches "by the name table".
3. **Values after 30 s.** Log: `bridge values after 30 s: X of Y bound capabilities got
   a state`. Note which capabilities are listed under "no state at all" with the toilet
   connected: those are either functions the model lacks or a mismatch.
4. **Status view.** "Entities recognized: N of M" matches the log. "App knows the
   firmware up to" shows 1.38.0. If the bridge runs a newer firmware, the note about a
   newer firmware is shown.
5. **Option lists.** Log lines `aqc_...: options from the entity: [...]` for the
   dropdowns and number ranges. Open the device page and check that the pickers
   (orientation light colour and activation, water hardness) show exactly those options.
   This confirms that Homey accepts `values` in `setCapabilityOptions`. An error
   `setCapabilityOptions` in the log means it does not.
6. **Time zone.** Log: `time zone: the bridge lists a time zone select` on the web
   installer image. With the device setting "Keep the bridge's time zone equal to
   Homey's" on (the default), a bridge on another zone is set when the session starts
   and the log says `time zone: the bridge was on ...; set to Homey's ...`. Status
   shows the bridge's zone. With the setting off and the zones different, "Use Homey's
   time zone" sets it and the log says `time zone: the bridge was set from ... to
   Homey's ...`. Check on the bridge's web page that the select changed, and that it
   is still right after a restart of the bridge.
7. **Who is seated.** Log, once per session: `presence: taken from the toilet's raw
   status (index 0) in this session`. With nobody seated, restart the bridge: the tile
   "User detected" must stay off, and neither "A user is detected" nor "Odor extraction
   starts" may fire. If the log says `presence: the firmware's seat sensor says on while
   the toilet's raw status says nobody is seated`, that is the firmware's sensor being
   wrong and the app ignoring it. `presence: the bridge gives no raw status with a seat
   value` means the app fell back to that sensor: note when.

## 3. Controls of the visit in progress

Sit down (or cover the sensor) for these.

1. **Seat gate.** With nobody seated, press "Start or stop shower". Expected: "This only
   works while someone is seated on the toilet, so the command was not sent." The same
   for the lady shower and the dryer.
2. **Toggle buttons.** Seated: shower, lady shower, dryer, stop. The tiles "Shower
   active", "Dryer running" follow within a second or two.
3. **Start and stop cards.** "Start the shower" while it runs does nothing; "Stop the
   shower" while it is stopped does nothing. The same for lady shower and dryer. This
   is the check that the firmware's running states are the right ones to decide from.
4. **Session levels.** Change spray intensity, arm position, water temperature, seat
   heating and dryer temperature from Homey while seated: the toilet follows, and the
   value in a stored profile does not change (Users and profiles view).
5. **Lid and flush.** "Open or close lid" and, on a toilet with the flush module,
   "Flush".
6. **Orientation light.** On and off, colour, brightness. On a Sela also the two time
   windows: set a time from a Flow card and read it back on the device page. On a
   toilet that does not report whether the light is lit (a Mera Comfort), switching the
   tile must fail with "This toilet does not report whether the orientation light is on
   ..." and the tile must not flip.
7. **Remote control buttons.** Press buttons on the remote: the trigger "A remote
   control button was pressed" fires once per press with the button's name.
8. **Faults.** If the toilet shows a fault: the "Last error" text, the problem alarm and
   the Status view agree. A log line `the "Last error" text "..." is neither a fault code
   nor a known "no error"` means the firmware words it in a way this app does not know:
   note the exact text.

9. **Odor extraction running.** The app works this tile out itself. Sit down: it goes
   on. Get up: it stays on for the run-on time of the device settings (120 s) and then
   goes off. Compare with the fan you hear. Press "Start or stop odor extraction" with
   nobody seated: on, and off again after the run-on time. Switch "Odor extraction
   enabled this session" off while seated: the tile goes off; check that the fan does
   too. "Odor extraction today" counts a start at once and does not count it twice
   when the bridge has read the toilet's own counter after the visit.

## 4. Toilet link and maintenance

1. **Toilet away.** Switch the toilet off at the wall (or move the bridge out of range).
   After about 20 s the device shows the warning "The bridge is online, but it has no
   Bluetooth connection to the toilet." and stays available. A command then fails with
   "The bridge has no connection to the toilet right now ...". Log: `the bridge has no
   connection to the toilet`.
2. **Maintenance off.** Press a maintenance function (descaling start, filter reset)
   with maintenance off. Expected: "This is a maintenance function. The bridge only
   offers it while physical maintenance is switched on ...".
3. **Maintenance on.** Accept the notice on the bridge's `/maintenance` page once, then
   hold the maintenance key on the remote control. The maintenance tiles appear on the
   device (log: `added N capabilities whose entity the bridge lists now`), and the
   Status view says maintenance is on. After 60 minutes it switches itself off.
4. **Switching it off from Homey** works; switching it on from Homey gives "Physical
   maintenance can only be switched on at the toilet ...".

## 5. Calibrate lid (at your own risk, maintenance on)

1. The view leads through maintenance first, then **Start**, the angle steps and
   **Save**. Each press logs `lid: sent "..."`. The toilet does not confirm a step, so
   watch the lid.
2. Start the opening angle and close the repair screen without saving. Log: `lid: the
   repair view was closed with the opening angle open: saved the position`. This is the
   check of the repair session's "disconnect" handler: if the line is missing, Homey
   did not call it, and the device shows the warning about an unsaved adjustment
   instead.
3. With someone seated the routine does not start ("Someone is sitting on the toilet
   ...").

## 6. Users, profiles and linking

1. **Overview.** Users and profiles lists the base settings and the profiles with their
   names, values and ranges as the toilet has them.
2. **Stored settings.** Change a stored level of a profile from the view and from the
   Flow card "Set a profile level": the Geberit Home app shows the new value, and the
   live session does not change.
3. **Linking a phone.** Choose Apple or Android and start the capture. Log: `device
   link: the bridge waits N s for an Android device to pair, for profile P` (the Android
   switch is set first, then the capture starts: check that an Android phone is really
   captured as one). After pairing, the profile shows "a device is linked". The key
   itself is never shown or logged.
4. **Recognition.** Walk up with the linked phone: "Recognized user" and the per-profile
   signal strength update, and the trigger for a recognized user fires.
5. **Activate and store a profile** from the Flow cards.

## 7. Pairing view

1. **Pair with the toilet** and the remote control pairing window behave as in the
   firmware's own web page.
2. **Search for a nearby toilet** (asks first). Log: `pairing: the bridge was told to
   forget its toilet and search for a nearby one`. "Toilet connected" goes off and comes
   back when the bridge has found one.
3. **Rediscover functions.** Log: `pairing: the bridge was told to discover the toilet's
   functions again`. Afterwards the bridge may list other entities; the tiles follow
   within a few minutes (see pruning below).
4. **Read everything from the toilet again** (Status view): the values refresh.

## 8. Capabilities the model does not have

1. Three minutes after the bridge has identified the toilet, the log has `removed N
   capabilities this toilet has no entity for (...)` with their ids. Check the list
   against the model: nothing the toilet has may be in it. This is also the first time
   `removeCapability` runs on a live device: the device page must still open, and Flows
   that use other cards must be intact.
2. If the log says `only N entities matched: not removing any capability` or `the bridge
   had not identified the toilet when this session started`, nothing was removed, on
   purpose. Note why.
3. Restart the app: nothing is removed twice, and nothing comes back that was removed.

## 9. Address changes, unplugging and restarting

Real figures: the app pings the bridge every 5 s and gives up after three unanswered
pings, so a bridge that loses power is noticed after about 20 to 25 s. It then tries
again every 15 s. The Flow trigger for a lost connection fires after a further 60 s
without the bridge.

1. **Unplug the bridge.** For the first 20 to 25 s the device still looks available and
   a command reports no error (it goes into a dead connection). Then: unavailable with
   "Lost the connection to the bridge, reconnecting…", and after the next attempts the
   cause, "Nothing answers at ..." or "... refused the connection ...". About 80 to 90 s
   after the plug was pulled the log says `no connection to the bridge for 60 s` and
   the card "The connection to the bridge is lost" fires. The device must stay unavailable the whole time.
2. **Plug it in again.** Available within about half a minute, the card "The connection
   to the bridge is restored" fires once, and the day counters continue.
3. **Restart the bridge** from the Status view (asks first) and from the Flow card
   "Restart the bridge". Back within about half a minute. Neither connection card fires
   for such a short drop.
4. **Start the app with a wrong key stored.** Change the key in the device settings to a
   well-formed but wrong one and restart the app. The device must stay unavailable with
   "The bridge rejected the API encryption key ..." and must not turn available by
   itself after a few seconds. Homey's discovery sets a device available on its own;
   the app says "unavailable" again one second after each discovery callback. If the
   tile looks normal with old values, that is the defect this check is for.
5. **Start the app with the bridge unplugged.** The same: unavailable with a cause, not
   available with old values.
6. **New IP address.** Give the bridge another address (DHCP reservation, or restart
   the router). Log: `mDNS: the bridge is at ...` and `the bridge moved from ... to ...:
   following it`. The address in the device settings changes by itself.
7. **Another board at the old address.** Not followed, with the log line `this is
   another bridge (MAC ...) than the one this device was paired with`.
8. **Reconnect** in the Status view opens the connection again without losing what the
   Flow triggers compare with.
9. **A bridge that hangs.** If the bridge's web page answers while the device is
   unavailable, the message must be "The bridge answers at ... but closes every
   connection before it is ready. ..." with the advice to restart the bridge, not the
   advice to check the key. After the restart the device is back by itself within
   about half a minute.

## 10. Dates and counters

1. **Last descaling, both device types.** Compare "Last descaling" with the Geberit
   Home app. The bridge path shows the date as the firmware sends it, without shifting
   it by a time zone (the toilet's clock keeps local time). The proxy path shows the
   toilet's timestamp in Homey's time zone. Around midnight the two can differ by a
   day, and only one of them can match the Geberit app.
2. **Days until shower lock** and "Descaling requested since": compare with the Geberit
   Home app.
3. **Day counters.** "Showers since midnight" is the app's own count from the lifetime
   counter; "Showers today" is the toilet's, which it resets once a night. They should
   normally agree. Note when they do not.
4. **The added lifetime counters** (showers with oscillation, arm cleanings, system
   flushes) show on models that list them and are pruned on models that do not.

## 11. Results of the first hardware run (2026-12-22)

One run so far: a Geberit AquaClean Mera Comfort (toilet firmware RS30 TS206) and a
Seeed XIAO ESP32-S3 with the firmware author's test build 1.38.0-test3 (English,
Route: Native API), with this app at version 1.16.0. The bridge's own event stream
was recorded from 18:26 to 20:16; the times below are from it.

What worked:

- Pairing in Homey with the key from the bridge's `/setup` page, over the encrypted
  link (section 1).
- Recognition of the entities: 244 of the 280 the bridge listed, none of them
  ambiguous (section 2).
- Values arrived in Homey and followed the toilet.
- "Open or close lid" from Homey moved the lid.

What did not, or was not as expected:

- **The orientation light cannot be switched** on a Mera Comfort with this firmware.
  The toilet does not report whether the light is lit (status 9 is -1), and the
  firmware then drops the command: the tile went on at 18:36:22 and fell back at
  18:36:26.
- **"User detected" was wrong.** The firmware's sensor was on while the toilet's raw
  status said nobody was seated (nearly all the time from 18:26 until the first real
  visit at 19:26, and again from 20:07:06). The wrong value came with the bridge's read
  of the toilet, not with the start of the bridge: after the restart at 19:55:33 the
  sensor was off for as long as the toilet was away, and it went on at 20:07:05, four
  seconds after "Connected to the toilet" and directly after the log line "Device data
  proc 55: 01". It did follow real changes of the seat (19:27:02 to 19:27:13).
- **Passing the remote control through the bridge did not work.** The toilet refused
  to pair with the bridge (reason 0x52, seventeen times in a row at 19:35), so every
  key of the remote control was logged with "toilet not reachable as remote control".
  The bridge still connected to the toilet by itself, which is what Homey uses.
- **The bridge carried out the keys it knows itself.** The remote control was paired
  with the bridge at 19:21:41. From then on the keys the bridge knows became commands
  of the bridge: 19:51:08 "Button 02 spray_minus" and "Spray intensity -> 1", 19:51:18
  "Spray intensity -> 2", 19:51:27 "Spray arm position -> 1". The shower key started
  the shower at 19:26:30 and the Lady shower key the Lady shower at 19:26:44, with
  someone seated; with nobody seated both were refused ("only works while someone is
  seated"). The dryer, odor extraction and fourth profile keys (codes 07, 08 and 0c)
  were logged as "unknown".
- **With the remote control paired, the bridge lost the toilet after a restart.** After
  the restart at 19:55:33 the toilet closed the connection during service discovery
  every few seconds ("GATT server: toilet gone", 188 times from 19:56:17 to 20:06:57),
  with the bridge's health at "OK". It ended with "Unpair remote control" on the bridge
  at 20:06:57: the bridge was connected to the toilet at 20:07:01. After the reboot at
  19:35:51, with the same remote control paired, the bridge had held the toilet (it
  was connected in every state dump from 19:36:24 to 19:54:59). In Homey the button is
  "Forget the remote control" on the repair screen **Pairing**, which does not need
  the toilet; that was not tried on the hardware.
- **The bridge can hang after a Wi-Fi roam.** After the roam at 19:51:57 its web
  server answered, but the bridge wrote no more log lines and its native API closed
  every connection until it was restarted at 19:55:33. Homey told its user to check
  the API key, although the key was right.
- **The time zone** of the test build was Europe/London, and the bridge sets the
  toilet's clock from it (the recording shows it doing so 52 times).

What version 1.16.1 changes because of it. None of this has been on the hardware yet:

- "User detected" is taken from the toilet's raw status, and from the firmware's
  sensor only when the raw status has no value for the seat (section 2, item 7).
- Switching the orientation light fails with the reason when the raw status says the
  toilet does not report it (section 3, item 6).
- A bridge that turns connections away after it has worked with the same address and
  key is reported as probably hung, with the advice to restart it (section 9, item 9).
- The bridge's time zone is kept equal to Homey's, as a device setting that is on by
  default (section 2, item 6).
- New: "Odor extraction running", which the app works out itself (section 3, item 9).

Everything else in this list was not looked at in that run and is still open. So is
the firmware in another language than English, and every other toilet model.

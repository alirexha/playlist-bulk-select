# Playlist Bulk Select

A browser extension for YouTube playlists: tick many videos, then remove them together or copy their links in one line.

![A playlist with three videos ticked and a bar with Select all, Clear, Copy links and Remove](docs/screenshot.png)

The picture shows the extension on the test page in this repository, with made-up videos. You can try a working demo at [alirexha.github.io/playlist-bulk-select](https://alirexha.github.io/playlist-bulk-select/).

## Install

It is not in the browser stores. You add it from a file.

### Zen, Firefox Developer Edition, Firefox Nightly

1. Open `about:config`, search for `xpinstall.signatures.required` and set it to `false`. The browser then accepts add-ons that Mozilla has not signed, so be careful which ones you add.
2. Download the `.xpi` file from the [latest release](https://github.com/alirexha/playlist-bulk-select/releases/latest).
3. If the browser does not offer to add it by itself, open `about:addons`, click the gear, choose **Install Add-on From File** and pick the file.

The normal Firefox release refuses unsigned add-ons and ignores that setting. There you can only try it until the next restart: open `about:debugging`, click **This Firefox**, then **Load Temporary Add-on**, and pick the file. It needs Firefox 128 or newer.

### Chrome, Edge, Brave and other Chromium browsers

1. Download the `.zip` file from the [latest release](https://github.com/alirexha/playlist-bulk-select/releases/latest) and unpack it into a folder you will keep.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and pick the folder.

The browser reads the extension from that folder, so do not delete it. To update, replace the files and press the reload button on the extension's card. It needs Chromium 111 or newer.

## Use

Open a playlist at `youtube.com/playlist?list=…` and point at a video. A round box shows on its thumbnail.

- Click a box to tick the video. **Shift+click** another box to tick everything between the two.
- **Select all** loads the rest of a long playlist first, because YouTube loads it in parts, and then ticks every video.
- **Copy links** puts the links on your clipboard in one line, in playlist order:

  ```
  https://www.youtube.com/watch?v=ID1 - https://www.youtube.com/watch?v=ID2 - https://www.youtube.com/watch?v=ID3
  ```

- **Remove** asks first. Press it again within 4 seconds and the ticked videos leave the playlist. There is no undo.
- **Clear** or **Esc** takes every tick away.

## What it does not do

- It does not delete videos from YouTube. Remove only takes them out of the playlist.
- It shows Remove only on playlists YouTube lets you edit, such as your own and Watch later. On other playlists you can still tick and copy.
- It cannot tick deleted or private videos, because YouTube hides them from the page.
- It does not move videos to another playlist, sort them or download them.
- It was not tested on Liked videos.
- If YouTube changes its page, the boxes or Remove may stop working until the extension is updated.

## Privacy

- **It reads** the playlist page you have open: the video ids and their places in the list.
- **It sends** nothing until you confirm Remove. Then it hands YouTube's own page a "remove from playlist" command, the same one the menu next to a video uses, with up to 50 ticked videos in each. YouTube's page signs it and sends it to YouTube. The extension itself makes no request and reads no cookie.
- **It keeps** nothing. There is no storage, no analytics, no update check and no other server.
- **It asks for** access to `www.youtube.com` and for no other permission.

All of this is in one file you can read: [`extension/content.js`](extension/content.js).

## Build and test

`python pack.py` builds the `.xpi` and the `.zip` into `dist/`. The same source always gives the same bytes, so you can compare your own build with a release file.

The test runs the real extension on a local model of the page. It needs no account and no network, and it blocks every request that leaves the model:

```
pip install -r test/requirements.txt
playwright install chromium
python test/run.py
```

## Licence

[MIT](LICENSE). The two fonts of the website are under the SIL Open Font License, see [`docs/fonts/`](docs/fonts/).

This project is not affiliated with YouTube or Google. YouTube is a trademark of Google LLC.

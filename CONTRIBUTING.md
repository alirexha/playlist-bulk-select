# Contributing

Bug reports and fixes are welcome. YouTube changes its page often, so the exact browser version and what you clicked help a lot. [Open a bug report](https://github.com/alirexha/playlist-bulk-select/issues/new/choose).

For a new feature, open an issue first. Then we can agree on it before you spend time.

## Try a change

The whole extension is `extension/content.js` and `extension/content.css`. There is no build step, you load the folder:

- **Firefox, Zen:** open `about:debugging#/runtime/this-firefox`, choose Load Temporary Add-on and pick `extension/manifest.json`.
- **Chrome, Edge, Brave:** open `chrome://extensions`, turn on Developer mode, choose Load unpacked and pick the `extension` folder.

Reload the extension and the YouTube page after each change.

## Test it

The test needs no account. It runs the extension on a local model of the page:

```
pip install -r test/requirements.txt
playwright install chromium
python test/run.py
```

The same test runs on every pull request, also with the packed file. If you fix a bug, add a case to `test/run.py` that fails without your fix.

## What stays as it is

- The extension makes no request of its own. Remove goes through YouTube's own page, and only after a confirmation.
- No storage, no analytics and no new permission.

Write your change in `CHANGELOG.md` in one plain line. Contributions are under the [MIT License](LICENSE), like the rest of the project.

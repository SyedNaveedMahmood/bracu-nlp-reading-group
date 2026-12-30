# Connecting the website to a Google Sheet

The site in [`docs/`](../docs) is static. [`Code.gs`](Code.gs) runs inside a Google Sheet, stores registrations, papers and votes there, and emails sign-in codes.

## 1. Create the database

1. Create a blank Google Sheet. Codes are emailed from the account that deploys the script, so use the one the group should hear from.
2. In the Sheet, open **Extensions → Apps Script**.
3. Delete the sample code, paste in all of `Code.gs`, and save.
4. Choose `setup` in the function menu and press **Run**. Google asks for permission to edit the Sheet and send email. For a personal script it may warn that the app is unverified: choose **Advanced**, then continue.
5. The Sheet now has five tabs: Sessions, Papers, Votes, Members and Settings.

## 2. Deploy it

1. Press **Deploy → New deployment**, and pick **Web app** as the type.
2. Set **Execute as** to *Me* and **Who has access** to *Anyone*.
3. Deploy and copy the web app URL, which ends in `/exec`.
4. Open that URL in a private window. You should see text starting `{"ok":true`.
5. Paste the URL into `apiUrl` in [`docs/config.js`](../docs/config.js) and commit. The URL is not a secret.

After changing `Code.gs`, use **Deploy → Manage deployments → Edit → New version**. This keeps the same URL.

## 3. Turn on GitHub Pages

In the repository, open **Settings → Pages**, choose **Deploy from a branch**, then `main` and `/docs`.

The address will be <https://syednaveedmahmood.github.io/bracu-nlp-reading-group/>.

## Running the group from the Sheet

| To do this | Edit |
| --- | --- |
| Set the time or room | `Sessions`: `time` and `place` |
| Add a session | A new row in `Sessions`. Write the date as `2027-01-10`. The page shows the next one and moves it to Past papers the day after. |
| Add slides | `slides_url` in `Sessions` (an `https://` link) |
| Take a paper off the ballot | Change its `status` in `Papers` from `open` to anything else, such as `chosen`. Members get those votes back for the next round, and the old votes stay on record. |
| Pause voting | Set `voting_open` to `no` in `Settings` |
| Remove a member | Delete their row in `Members`, and their rows in `Votes` |

Do not rename the tabs or the headings in row 1.

## Good to know

- Keep the Sheet private: it holds names and email addresses. The website only ever receives session details, papers and vote totals.
- Each person has three votes, tied to an email address they confirmed with a code. Someone with two email addresses can still register twice.
- Google limits how many emails a script can send per day (100 recipients for a personal account at the time of writing). Each code uses one.

// Paste the web app URL from Apps Script between the quotes (see apps-script/SETUP.md).
// While it is empty, the site shows the sessions below and keeps registration and voting off.
window.SITE = {
  apiUrl: '',
  // Shown until the Google Sheet has loaded. Once connected, edit sessions in the Sheet.
  sessions: [
    {
      date: '2027-01-03',
      time: '',
      place: '',
      title: 'From Word to World: Can Large Language Models be Implicit Text-based World Models?',
      paperUrl: 'https://aclanthology.org/2026.acl-long.366.pdf',
      presenter: 'Nafisa',
      slidesUrl: '',
      note: 'Read the paper, and a bit on world models in general.',
    },
  ],
};

# AI usage
Tool: VS Code (Copilot). It profiled the CSVs, wrote the first version of the code and drafted these documents.
AI - Helps for the coding part to build this website.

## Where the AI was wrong
Its first data check did not map "MDU" and "CBE" to Madurai and Coimbatore. It reported 9.7% of visits as outside the BDM's territory; after the fix it was 4.8%. It was caught by listing the distinct town names.

- It changed save times to include microseconds and that broke Manager → Shops with a server error, because old
  and new times were in different formats. It only showed once the database had both kinds. It found this itself
  while taking a screenshot and fixed it (`format="ISO8601"`).
- After saving a visit offline, the list refreshed, jumped to the next shop and wiped the "Saved" message. Caught by
  its offline browser test.
- Visits and their proof are matched on save time and shop, to the second. Two saves in the same second got each
  other's proof. Caught in its test; save times are now always unique per shop.
- Smaller slips it fixed: a removed space in the `MANAGER_PIN` line, the screenshot inside the phone frame was cut
  off on the left, and one test used a port Chrome blocks.

## What I checked myself
I check the did the data correctly pushed to the frontend, did the reps have a user friendly interaction, added the maps to check the locations correctly,
add visits to check their upcoming and the previous records, the manager can able to interact with the reps and can see their activities . Added qr sticker for each shops for better verifications. Out of 800 , 100+ wouldn't have the proper location details.I checked some to ensure a reliable usage of website, so added pins for demo for manager and the reps.Checked the how it will behave on browsers on mobile by using the playwright tool


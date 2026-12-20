# AI usage
Tool: Claude (chat). It profiled the CSVs, wrote the first version of the code and drafted these documents.

## Where the AI was wrong
Its first data check did not map `MDU` and `CBE` to Madurai and Coimbatore. It reported 9.7% of visits
as outside the BDM's territory; after the fix it was 4.8%. It was caught by listing the distinct town names.

Second: the QR stickers. 18 of 820 did not read back until a second reader was added; found by testing every sticker.
Third: a review found saving a visit crashed (browser time had a UTC marker, the server's did not) and the browser could send its own GPS/QR/owner-confirmed flags. Both fixed; the server now records them.

## What I checked myself
TODO: write your own check here.

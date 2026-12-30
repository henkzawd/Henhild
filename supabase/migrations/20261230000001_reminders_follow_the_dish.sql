-- Reminders such as "Husk å legge kyllingen til lørdag i kjernemelk i kveld" were plain text on the day before, and
-- stayed there when the dish was moved or removed. The app now works them out from the next day's dish, so the old
-- texts go. Only sentences that start with "Husk", name another day and say "i kveld".
update public.meal_plan_entries
   set note = nullif(btrim(regexp_replace(note, '(^|\s)Husk [^.!]*(mandag|tirsdag|onsdag|torsdag|fredag|lørdag|søndag|i morgen)[^.!]*i kveld[.!]?', '', 'gi')), '')
 where date >= current_date - 1
   and note ~* '(^|\s)Husk [^.!]*(mandag|tirsdag|onsdag|torsdag|fredag|lørdag|søndag|i morgen)[^.!]*i kveld';

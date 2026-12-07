-- Marks the popular Oda recipes added in 20261219000001_oda_recipes.sql as "oda-favoritt".
update public.recipes
set tags = array_append(tags, 'oda-favoritt')
where not ('oda-favoritt' = any(tags))
  and source_url in (
    'https://oda.com/no/recipes/3010-silje-feiring-sesamkylling-med-ris-og-brokkolini/',
    'https://oda.com/no/recipes/2283-oda-alt-i-ett-pasta-med-kjottboller/',
    'https://oda.com/no/recipes/2301-oda-tandoorikylling-i-pita/',
    'https://oda.com/no/recipes/2912-oda-alt-i-ett-panne-med-kjottsaus-og-potetmos/',
    'https://oda.com/no/recipes/1696-oda-tortelliniform-med-mozzarella/',
    'https://oda.com/no/recipes/3004-oda-rask-kylling-stroganoff/',
    'https://oda.com/no/recipes/1984-oda-brennende-kjaerlighet/',
    'https://oda.com/no/recipes/2795-oda-pasta-med-torsk-i-rod-pesto/',
    'https://oda.com/no/recipes/2294-oda-pastapanne-med-kylling-bacon-og-spinat/',
    'https://oda.com/no/recipes/3788-silje-feiring-rask-kremet-kyllingpanne-med-parmesan-og-pasta/',
    'https://oda.com/no/recipes/2843-oda-laks-med-basilikum-og-kremet-brokkolipasta/',
    'https://oda.com/no/recipes/3618-silje-feiring-rask-wok-med-svin-og-risnudler/',
    'https://oda.com/no/recipes/4210-silje-feiring-rask-kremet-kokoscurry-med-laks/',
    'https://oda.com/no/recipes/2428-oda-enchiladas-med-kjottdeig/',
    'https://oda.com/no/recipes/4211-oda-rask-pasta-med-rod-pesto-og-mozzarella/',
    'https://oda.com/no/recipes/2885-oda-thaisuppe-med-torsk/'
  );

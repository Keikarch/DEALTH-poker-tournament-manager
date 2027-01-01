  /* 平文HTTPで開かれたら、すぐHTTPSへ移る（本来はCloudflareの「Always Use HTTPS」で転送する。
     こちらは設定が外れた場合の保険）。ローカル開発（localhost）はそのまま。 */
  if(location.protocol==="http:"&&!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)){
    location.replace("https://"+location.host+location.pathname+location.search+location.hash);
  }

# Déjà Vu

**Claude aynı başarısız düzeltmeyi asla iki kez denemez.**

Déjà Vu, her hata için başarısız olmuş her düzeltmeyi oturumlar arasında bile hatırlayan ve döngüyü kıran bir Claude Code eklentisidir.

## Ne yapar?

- Bir test ya da derleme hata verdiğinde hatanın **parmak izini** çıkarır. Satır numarası, dosya yolu veya saat değişse bile aynı hatayı tanır.
- Hatadan sonra Claude'un yaptığı değişiklikleri o hataya karşı bir **deneme** olarak kaydeder.
- **Hata 2. kez gelince** Claude'a neyin denendiğini ve neden işe yaramadığını hatırlatır.
- **3. kez gelince** Claude, yeni bir kök neden tahmini yazıp eski denemelerden farkını açıklayana kadar dosya değiştiremez. Bu kilit dosyaya yazan kabuk komutlarını da (`echo >`, `sed -i`, `tee`, `cp`, `python -c`…) kapsar.
- **5. kez gelince** sana son çalışan hâle dönmeyi önerir. Sen evet demeden hiçbir şey geri alınmaz.
- Yeni oturumda çözülmemiş hataları hatırlatır.

Her şey proje klasöründe (`.dejavu/`) kalır ve bu klasör varsayılan olarak git'e girmez. Bulut, hesap, API anahtarı ya da veri toplama yoktur.

## Kurulum

```
/plugin marketplace add KorkmazXL/deja-vu
/plugin install deja-vu@deja-vu
```

Mesajların Türkçe gelmesi için `.dejavu/config.json` dosyasına şunu yaz:

```json
{ "language": "tr" }
```

## Komutlar

- `/deja-vu:status`: tekrar eden hataları ve başarısız denemeleri gösterir
- `/deja-vu:rethink`: yeni kök neden tahmini yazdırıp düzenlemeleri açar
- `/deja-vu:rollback`: son çalışan hâli gösterir, ancak onay verirsen geri döner
- `/deja-vu:mute <id>`: bir hatayı susturur
- `/deja-vu:forget <id>`: bir hatanın geçmişini siler

Ayrıntılar için [İngilizce README](README.md) dosyasına bakabilirsin.

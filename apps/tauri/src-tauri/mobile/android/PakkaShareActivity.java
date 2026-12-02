package dev.pakka.gui;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/** Translate Android text shares to the same in-package ingress as cold/warm deep links. */
public final class PakkaShareActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            Intent incoming = getIntent();
            if (incoming == null || !Intent.ACTION_SEND.equals(incoming.getAction())) return;
            CharSequence value = incoming.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (value == null || value.length() == 0 || value.length() > 8192) return;
            String text = value.toString();
            Uri target;
            if (text.startsWith("pakka://pair?")) {
                target = Uri.parse(text);
            } else {
                Uri.Builder builder = new Uri.Builder().scheme("pakka").authority("share");
                String scheme = Uri.parse(text).getScheme();
                builder.appendQueryParameter("http".equals(scheme) || "https".equals(scheme) ? "url" : "text", text);
                String title = incoming.getStringExtra(Intent.EXTRA_SUBJECT);
                if (title != null && title.length() <= 256) builder.appendQueryParameter("title", title);
                target = builder.build();
            }
            if (target.toString().length() <= 16384) {
                startActivity(new Intent(Intent.ACTION_VIEW, target).setPackage(getPackageName())
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP));
            }
        } finally {
            finish();
        }
    }
}

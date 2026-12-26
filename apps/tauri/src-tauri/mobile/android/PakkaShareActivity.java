package dev.pakka.gui;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.BadParcelableException;
import android.os.Bundle;
import java.util.ArrayList;
import java.util.List;

/** Forward text and content references to the in-package deep link receiver. */
public final class PakkaShareActivity extends Activity {
    @SuppressWarnings("deprecation") // Also supports devices below API 33.
    private static List<Uri> files(Intent incoming, boolean multiple) {
        List<Uri> refs = new ArrayList<>();
        if (!incoming.hasExtra(Intent.EXTRA_STREAM)) return refs;
        if (multiple) {
            List<?> streams = incoming.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams == null || streams.size() > 32) return null;
            for (Object stream : streams) {
                if (!(stream instanceof Uri)) return null;
                refs.add((Uri) stream);
            }
        } else {
            Object stream = incoming.getParcelableExtra(Intent.EXTRA_STREAM);
            if (!(stream instanceof Uri)) return null;
            refs.add((Uri) stream);
        }
        int length = 0;
        for (Uri ref : refs) {
            length += ref.toString().length();
            if (!"content".equals(ref.getScheme()) || ref.getHost() == null || length > 16384) return null;
        }
        return refs;
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            Intent incoming = getIntent();
            if (incoming == null) return;
            boolean multiple = Intent.ACTION_SEND_MULTIPLE.equals(incoming.getAction());
            if (!multiple && !Intent.ACTION_SEND.equals(incoming.getAction())) return;
            List<Uri> refs = files(incoming, multiple);
            if (refs == null) return;
            CharSequence value = incoming.getCharSequenceExtra(Intent.EXTRA_TEXT);
            String text = value == null ? "" : value.toString();
            if (text.length() > 8192 || (text.isEmpty() && refs.isEmpty())) return;
            Uri target;
            if (refs.isEmpty() && text.startsWith("pakka://pair?")) {
                target = Uri.parse(text);
            } else {
                Uri.Builder builder = new Uri.Builder().scheme("pakka").authority("share");
                if (!text.isEmpty()) {
                    String scheme = Uri.parse(text).getScheme();
                    builder.appendQueryParameter("http".equals(scheme) || "https".equals(scheme) ? "url" : "text", text);
                }
                for (Uri ref : refs) builder.appendQueryParameter("file", ref.toString());
                String title = incoming.getStringExtra(Intent.EXTRA_SUBJECT);
                if (title != null && title.length() <= 256) builder.appendQueryParameter("title", title);
                target = builder.build();
            }
            if (target.toString().length() > 16384) return;
            Intent view = new Intent(Intent.ACTION_VIEW, target).setPackage(getPackageName())
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            if (!refs.isEmpty() && (incoming.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0) {
                ClipData clip = ClipData.newRawUri("", refs.get(0));
                for (int i = 1; i < refs.size(); i++) clip.addItem(new ClipData.Item(refs.get(i)));
                view.setClipData(clip);
                view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }
            startActivity(view);
        } catch (BadParcelableException | SecurityException ignored) {
            // Invalid system input or a revoked URI grant. Nothing to deliver.
        } finally {
            finish();
        }
    }
}

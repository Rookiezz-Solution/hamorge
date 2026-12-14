<?php
/**
 * HAM ORGE — make customer return requests visible and notify everyone.
 *
 * When a customer presses RETURN on the website, the site moves the order to a new
 * "Return requested" status. This snippet:
 *   1. registers that status, so it shows in WooCommerce → Orders (own tab with a count,
 *      highlighted label) instead of the order silently staying "Completed";
 *   2. emails the shop (admin email + support@hamorge.com) the moment it happens, with
 *      the customer's phone, address, items and reason;
 *   3. emails the customer a confirmation that the request was received.
 *
 * Add via the Snippets plugin (Snippets → Add New → paste this, PHP snippet,
 * "Run snippet everywhere", Save & Activate). Activate it BEFORE relying on the status:
 * until then the website still records the request as a note and a custom field, but
 * cannot change the order status.
 *
 * Deliverability: these go out through WordPress mail. If emails land in spam or never
 * arrive, install an SMTP plugin (e.g. WP Mail SMTP) — same fix as for order emails.
 */

// 1 ── The status ───────────────────────────────────────────────────────────────
add_action('init', function () {
    register_post_status('wc-return-requested', [
        'label'                     => 'Return requested',
        'public'                    => true,
        'exclude_from_search'       => false,
        'show_in_admin_all_list'    => true,
        'show_in_admin_status_list' => true,
        'label_count'               => _n_noop(
            'Return requested <span class="count">(%s)</span>',
            'Return requested <span class="count">(%s)</span>'
        ),
    ]);
});

add_filter('wc_order_statuses', function ($statuses) {
    $statuses['wc-return-requested'] = 'Return requested';
    return $statuses;
});

// Make it stand out in the orders list.
add_action('admin_head', function () {
    echo '<style>mark.order-status.status-return-requested{background:#f8d7da;color:#842029;font-weight:600}</style>';
});

// 2 + 3 ── Emails when an order moves to "Return requested" ───────────────────────
add_action('woocommerce_order_status_return-requested', function ($order_id, $order = null) {
    $order = $order instanceof WC_Order ? $order : wc_get_order($order_id);
    if (!$order) {
        return;
    }

    $mailer = WC()->mailer();
    $reason = (string) $order->get_meta('return_requested');

    $items = [];
    foreach ($order->get_items() as $item) {
        $size    = $item->get_meta('Size');
        $items[] = $item->get_name() . ($size ? ' (' . $size . ')' : '') . ' × ' . $item->get_quantity();
    }

    // To the shop
    $to = array_unique(array_filter([get_option('admin_email'), 'support@hamorge.com']));
    $shop  = '<p>A customer has requested a <strong>return</strong>.</p>';
    $shop .= '<p><strong>Order:</strong> <a href="' . esc_url($order->get_edit_order_url()) . '">#' . esc_html($order->get_order_number()) . '</a><br>';
    $shop .= '<strong>Reason:</strong> ' . esc_html($reason ?: '—') . '<br>';
    $shop .= '<strong>Items:</strong> ' . esc_html(implode(', ', $items)) . '<br>';
    $shop .= '<strong>Paid:</strong> ' . wp_kses_post($order->get_formatted_order_total()) . ' (' . esc_html($order->get_payment_method_title()) . ')</p>';
    $shop .= '<p><strong>Customer:</strong> ' . esc_html($order->get_formatted_billing_full_name()) . '<br>';
    $shop .= '<strong>Phone:</strong> ' . esc_html($order->get_billing_phone()) . '<br>';
    $shop .= '<strong>Email:</strong> ' . esc_html($order->get_billing_email()) . '<br>';
    $shop .= '<strong>Pickup address:</strong> ' . wp_kses_post($order->get_formatted_shipping_address() ?: $order->get_formatted_billing_address()) . '</p>';
    $shop .= '<p>Next: arrange the pickup (Shiprocket reverse pickup), then refund once the item is received.</p>';
    $mailer->send($to, 'Return requested — order #' . $order->get_order_number(), $mailer->wrap_message('Return requested', $shop));

    // To the customer
    $email = $order->get_billing_email();
    if ($email) {
        $msg  = '<p>Hi ' . esc_html($order->get_billing_first_name()) . ',</p>';
        $msg .= '<p>We have received your return request for order #' . esc_html($order->get_order_number()) . '. Our team will contact you shortly to arrange the pickup from your delivery address.</p>';
        $msg .= '<p>Once we receive the item, your refund will be issued to your original payment method within 3-7 working days.</p>';
        $msg .= '<p>Need help? Reply to this email or write to support@hamorge.com.</p>';
        $mailer->send($email, 'We received your return request — order #' . $order->get_order_number(), $mailer->wrap_message('Return request received', $msg));
    }

    $order->add_order_note('Return-request emails sent to the shop and the customer.');
}, 10, 2);

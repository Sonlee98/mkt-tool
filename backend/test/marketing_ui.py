"""Run via verifyMarketing.ts --browser against its isolated loopback server."""
from pathlib import Path
import sys
import os
import xml.etree.ElementTree as ET
import io
import subprocess
from PIL import Image, ImageDraw, ImageFont
import imageio_ffmpeg
from playwright.sync_api import sync_playwright, expect

fixture = Path(__file__).parent / "fixtures" / "marketing" / "cutoff.json"
with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    page = browser.new_page()
    page.goto(sys.argv[1] + '/login.html')
    page.get_by_label('Tên đăng nhập').fill('qa-browser')
    page.get_by_label('Mật khẩu').fill(os.environ['MARKETING_BROWSER_PASSWORD'])
    page.get_by_role('button',name='Đăng nhập').click()
    page.wait_for_url(sys.argv[1] + '/')
    for entry in ("/", "/MKTPRO_APP.html"):
        page.goto(sys.argv[1] + entry, wait_until="domcontentloaded")
        page.locator('[data-route="intraday"]').click()
        campaigns=page.locator('details').filter(has=page.locator('summary',has_text='Campaigns ('))
        campaigns.locator('summary').click()
        campaigns.locator('input[type=checkbox]').first.check()
        with page.expect_response(lambda r:'/api/v1/intraday/report?' in r.url and 'campaigns=' in r.url):
            campaigns.get_by_role('button',name='Apply').click()
        page.locator('#intradayTableWrap').get_by_role('button',name='Spend').click()
        expect(page.locator('#intradayTableWrap th').filter(has_text='Spend')).to_have_attribute('aria-sort','ascending')
        for route in ("cutoff", "channel", "cohort", "product-metrics", "compare-version"):
            # Navigation links may be inside a collapsed sidebar group.
            page.locator('[data-route="' + route + '"]').evaluate("(link) => link.click()")
            root = page.locator("#report-" + route)
            filters = root.locator("form").first
            filters.locator("[name=productId]").select_option("AIP922")
            filters.locator("[name=from]").fill("2026-11-18")
            filters.locator("[name=to]").fill("2026-11-25")
            if route not in ("cutoff", "channel"):
                filters.locator("[name=asOf]").fill("2026-11-25")
            filters.get_by_role("button").click()
            result = root.locator("[data-results]")
            if route == "cutoff":
                expect(result).to_contain_text("46.000")
                expect(filters.locator('[name=country] option').filter(has_text='VN')).to_have_count(1)
                filters.locator('[name=country]').select_option(['US','VN'])
                filters.locator('[name=channel]').select_option(['Facebook','Google Ads'])
                with page.expect_response(lambda r:'/reports/finance?' in r.url) as selection:
                    filters.get_by_role("button").click()
                summary=next(r for r in selection.value.json()['rows'] if r['dimension']=='total')
                assert summary['spend']==150333 and summary['revenue']==185000,summary
                other=next(o for o in filters.locator('[name=productId] option').evaluate_all('(options)=>options.map(o=>o.value)') if o!='AIP922')
                with page.expect_response(lambda r:'/reports/finance?' in r.url) as switched:
                    filters.locator('[name=productId]').select_option(other)
                assert 'country=' not in switched.value.url and 'channel=' not in switched.value.url
                with page.expect_response(lambda r:'/reports/finance?' in r.url):
                    filters.locator('[name=productId]').select_option('AIP922')
                root.locator("[data-import] summary").click()
                root.locator("[type=file]").set_input_files(str(fixture))
                root.get_by_role("button", name="Nhập cho app đã chọn").click()
                expect(root.locator("[data-import] output")).to_contain_text("Đã nhập 3 dòng")
            elif route == "channel":
                expect(result).to_contain_text("Organic")
                assert result.locator('.apero-grid').count()==5
                expect(result).to_contain_text('LTIA reward')
            elif route == "cohort":
                expect(result).to_contain_text("Chưa đủ ngày")
                expect(result).to_contain_text("Thiếu dữ liệu")
                assert result.locator('.apero-grid').count()==6
                grid=result.locator('.apero-grid').filter(has=page.get_by_role('heading',name='ROAS Ads By Date'))
                expect(grid).to_contain_text('ROAS Ads (%) D60')
                grid.locator('summary').click()
                grid.locator('[data-unit]').select_option('USD')
                expect(grid.locator('th').filter(has_text='Cost (USD)')).to_be_visible()
                grid.locator('summary').click()
                with page.expect_download() as book:
                    grid.locator('[data-excel]').click()
                assert len(ET.parse(book.value.path()).getroot())==1
            elif route == "product-metrics":
                expect(result).to_contain_text("230")
            else:
                expect(result).to_contain_text("1.100")
                filters.locator("[name=b]").select_option("1.0")
                filters.get_by_role("button").click()
                expect(result).to_contain_text("Chưa có dữ liệu phù hợp")
        for route, expected in (("business", "36.000"), ("monetization", "140.000")):
            page.locator('[data-route="'+route+'"]').click()
            root=page.locator("#report-"+route)
            expect(root.locator("[data-results]")).to_contain_text(expected)
            with page.expect_download() as downloaded:
                root.locator("[data-excel]").click()
            doc=ET.parse(downloaded.value.path())
            assert expected in ''.join(doc.getroot().itertext())
            root.locator("[data-drive]").click()
            expect(root.locator('[role=status]')).to_contain_text("GOOGLE_SHEETS_CLIENT_ID")
        page.locator('[data-route="admin"]').click()
        expect(page.locator('#adminTeam')).to_contain_text('QA Reader')
        page.locator('#adminTeam [data-add]').click()
        member=page.locator('#adminTeam form')
        for k,v in dict(name='Browser QA',username='browser-test-'+str(len(entry)),password='browser-test-password').items():
            member.locator('[name="'+k+'"]').fill(v)
        member.get_by_role('button',name='Lưu thành viên').click()
        expect(page.locator('#adminTeam [data-members]')).to_contain_text('Browser QA')
        page.locator('[data-route="data-management"]').click()
        page.locator('[onclick*="setTab(\'cutoff_input\')"]').click()
        manual=page.locator('#manualCutoff')
        manual.locator('[name=productId]').fill('AIP922')
        for k,v in dict(day='2026-11-16',country='VN',channel='Facebook',spend='100',revenue='120',source='Browser QA').items():
            manual.locator('[name="'+k+'"]').fill(v)
        manual.get_by_role('button').click()
        expect(manual.locator('output')).to_contain_text('Đã lưu')
        page.locator('[data-route="templates"]').click()
        expect(page.locator('#templatesTableContainer')).to_contain_text('Link App')
        page.locator('[onclick*="setTab(\'campaign\')"]').click()
        expect(page.locator('#templatesTableContainer')).to_contain_text('Language')
        page.locator('[onclick="TemplatesModule.openCreateModal()"]').click()
        page.locator('#tmplCamName').fill('QA campaign')
        page.get_by_text('Show more settings',exact=True).click()
        page.locator('#tmplCamAttribution').select_option('7-day click')
        with page.expect_response(lambda r:'/api/v1/templates/campaign' in r.url and r.request.method=='POST') as camp:
            page.locator('[onclick="TemplatesModule.saveNewTemplate()"]').click()
        assert camp.value.json()['item']['attribution']=='7-day click'
        page.locator('[onclick*="setTab(\'page\')"]').click()
        page.locator('[onclick="TemplatesModule.openCreateModal()"]').click()
        page.locator('#tmplPageName').fill('QA page')
        page.locator('#tmplPageId').fill('90000202')
        with page.expect_response(lambda r:'/api/v1/templates/page' in r.url and r.request.method=='POST') as saved_page:
            page.locator('[onclick="TemplatesModule.saveNewTemplate()"]').click()
        assert saved_page.value.json()['item']['pageId']=='90000202'
        page.locator('[onclick*="setTab(\'ads\')"]').click()
        page.locator('[onclick="TemplatesModule.openCreateModal()"]').click()
        page.locator('#tmplAdName').fill('QA multi-copy')
        page.locator('#tmplFbHeadline').fill('First headline')
        page.get_by_role('button',name='Add Headline').click()
        page.locator('[data-copy-for="tmplFbHeadline"]').fill('Second headline')
        with page.expect_response(lambda r:'/api/v1/templates/ads' in r.url and r.request.method=='POST') as saved:
            page.locator('[onclick="TemplatesModule.saveNewTemplate()"]').click()
        assert saved.value.json()['item']['copyPayload']['headlines'][-1]=='Second headline'
        page.get_by_role('row').filter(has_text='QA multi-copy').first.locator('summary').first.click()
        expect(page.get_by_role('row').filter(has_text='QA multi-copy').first).to_contain_text('Second headline')
        page.locator('[data-route="packages"]').click()
        expect(page.locator('#packagesTableBody tr').first).to_contain_text('act_')
        page.locator('#packagesTableBody [onclick*="openWizard"]').first.click()
        for _ in range(3):
            page.get_by_role('button',name='Tiếp theo').click()
        account=page.locator('#pkgInputAccount option').first.get_attribute('value')
        page.get_by_role('searchbox',name='Search ad account').fill(account)
        expect(page.locator('#pkgInputAccount option')).to_have_count(1)
        page.locator('#pkgWizardFooter').get_by_role('button',name='Hủy').click()
        page.locator('[data-route="tactics"]').click()
        page.locator('[onclick="TacticsModule.openModal()"]').click()
        page.locator('#newTacticName').fill('QA AND ' + entry)
        page.get_by_role('button',name='Add AND Condition').click()
        condition = page.locator('#ruleBuilderList [data-condition]').last
        condition.locator('[data-metric]').select_option('installs')
        condition.locator('[data-operator]').select_option('gt')
        condition.locator('[data-value]').fill('5')
        page.locator('[data-field=frequency]').select_option('hourly')
        with page.expect_response(lambda r:r.url.endswith('/tactics') and r.request.method=='POST') as created:
            page.locator('[onclick="TacticsModule.saveTactic()"]').click()
        rule = created.value.json()['item']['rules'][0]
        assert rule['frequency']=='hourly' and len(rule['conditions'])==3
        assert rule['conditions'][-1]==dict(metric='installs',operator='gt',value=5)
        row = page.locator("#tacticsTableBody tr").filter(has_text="QA · scheduled tactic")
        row.get_by_role("button", name="Mô phỏng").click()
        page.get_by_text("Lịch thực thi Meta và nhật ký", exact=True).click()
        expect(page.locator("#tacticViewModalBody")).to_contain_text("CONFIRMED")
        expect(page.locator("#tacticViewModalBody")).to_contain_text("SKIPPED")
        page.locator('#tacticViewModalBackdrop').get_by_role("button", name="Đóng").click()
        page.locator('[data-route="creatives"]').click()
        page.locator('button[data-id="cr-61"]').first.click()
        history = page.locator("#creativeVideoModalBackdrop")
        expect(history).to_contain_text("PENDING_REVIEW")
        expect(history).to_contain_text("APPROVED")
        expect(history).to_contain_text("act_102938402")
        expect(history).to_contain_text("QUEUED")
        history.locator('.modal-close-btn').click()
        page.locator('[onclick="CreativesModule.openUploadModal()"]').click()
        frame=Image.new('RGB',(720,180),'white')
        ImageDraw.Draw(frame).text((35,20),'CASINO',font=ImageFont.load_default(size=100),fill='black')
        buf=io.BytesIO()
        frame.save(buf,format='PNG')
        image=buf.getvalue()
        tag='bundle-test' if entry!='/' else 'index-test'
        page.locator('#creativeUploadFileInput').set_input_files({'name':tag+'.png','mimeType':'image/png','buffer':image})
        page.locator('#uploadTags').fill(tag)
        with page.expect_response(lambda r:'/api/v1/creatives/upload' in r.url and r.request.method=='POST') as media:
            page.locator('[onclick="CreativesModule.saveUploadedCreative()"]').click()
        item=media.value.json()['item']
        assert item['tags']==[tag]
        assert item['metaPolicy']=='Review' and 'casino' in item['metaPolicyReason'], item
        assert '1 khung hình' in item['metaPolicyReason']
        if entry=='/':
            headers={'x-admin-key':'isolated-verification'}
            video=subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(),'-loglevel','error','-loop','1','-f','image2pipe','-i','pipe:0','-t','2','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],input=image,capture_output=True,check=True,timeout=20).stdout
            upload_url=sys.argv[1]+'/api/v1/creatives/upload?productId=AIP922&fileName='
            def upload(name, mime, body):
                response=page.request.post(upload_url+name,data=body,headers={**headers,'content-type':mime},timeout=65000)
                assert response.ok,response.text()
                return response.json()['item']
            movie=upload('sample.mp4','video/mp4',video)
            assert movie['metaPolicy']=='Review' and '3 khung hình' in movie['metaPolicyReason'] and 'casino' in movie['metaPolicyReason'],movie
            invalid=page.request.post(upload_url+'broken.png',data=b'invalid image bytes',headers={**headers,'content-type':'image/png'})
            assert invalid.status==415
            recheck=page.request.post(sys.argv[1]+'/api/v1/creatives/recheck-policy',data={'creativeIds':[movie['id']]},headers=headers,timeout=65000)
            assert recheck.json()['flaggedCount']==1
            clean=io.BytesIO()
            Image.new('RGB',(320,240),'green').save(clean,format='PNG')
            normal=upload('casino.png','image/png',clean.getvalue())
            assert normal['metaPolicy']=='Approved' and 'không thấy từ khóa' in normal['metaPolicyReason'],normal
        assert page.request.get(sys.argv[1]+item['publicUrl']).body()==image
        page.locator('#creativeFacets select').first.select_option(tag)
        expect(page.locator('#creativeCardsGrid .creative-card')).to_have_count(1)
        expect(page.locator('#creativeCardsGrid')).to_contain_text(tag+'.png')
        if entry=='/':
            page.locator('#creativeCardsGrid input[type=checkbox]').check()
            with page.expect_response(lambda r:r.url.endswith('/campaigns/bulk-preview')):
                page.locator('button[onclick="CreativesModule.openBulkLaunchModal()"]:visible').first.click()
            modal=page.locator('#bulkLaunchModalBackdrop')
            desired=modal.locator('input[onchange*="pkg_fb_single_tk01"]')
            if not desired.is_checked():
                with page.expect_response(lambda r:r.url.endswith('/campaigns/bulk-preview')):
                    desired.check()
            for extra in modal.locator('input[onchange*="togglePackageSelection"]:checked:not([onchange*="pkg_fb_single_tk01"])').all():
                with page.expect_response(lambda r:r.url.endswith('/campaigns/bulk-preview')):
                    extra.uncheck()
            modal.locator('#chkLaunchPaused').check()
            with page.expect_response(lambda r:r.url.endswith('/campaigns/bulk-launch')) as launch:
                modal.locator('[onclick="CreativesModule.startBulkLaunch()"]').click()
            batch=launch.value.json()['batchId']
            for _ in range(60):
                job=page.request.get(sys.argv[1]+'/api/v1/campaigns/batches/'+batch,headers={'x-admin-key':'isolated-verification'}).json()['jobs'][0]
                if job['status'] in ('SUCCEEDED','FAILED'): break
                page.wait_for_timeout(250)
            assert job['status']=='SUCCEEDED' and job['platformCampaignId'].startswith('qa_campaigns_'),job
    browser.close()
print("PASS Chromium: Intraday campaign filter and sorting, four template tabs, three template forms, Package account search, Tactic, Creative, four Cutoff views, six Cohort grids, five Channel grids, Product and Compare Version; both entries")

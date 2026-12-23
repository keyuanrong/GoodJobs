from __future__ import annotations


PLATFORMS = {
    "boss": {
        "id": "boss",
        "name": "BOSS 直聘",
        "status": "available",
        "implemented": True,
        "homeUrl": "https://www.zhipin.com/web/geek/job",
        "requiredJobFields": ["title", "company", "detail"],
        "companyExtraction": {
            "listSelectors": [".boss-name", ".job-card-footer .boss-info .boss-name"],
            "detailSelectors": [".job-boss-info a[href*='/gongsi/']", ".job-detail-company .company-name"],
            "structuredFields": ["hiringOrganization.name", "brandComInfo.brandName"],
        },
        "capabilities": {
            "search": True,
            "companyName": True,
            "greeting": True,
            "initialAttachment": False,
            "pdfResume": False,
            "imageMessage": False,
            "platformResume": False,
            "messagePolling": False,
        },
        "note": "自动发送时只打一次招呼。",
    },
    "zhaopin": {
        "id": "zhaopin",
        "name": "智联招聘",
        "status": "available",
        "implemented": True,
        "manualConfirmationRequired": False,
        "homeUrl": "https://www.zhaopin.com/",
        "requiredJobFields": ["title", "company", "detail"],
        "companyExtraction": {
            "listSelectors": [
                ".job-card__company-name",
                ".job-card__company-name--link",
                ".iteminfo__line1__compname__name",
                "[ka^='search-list_company_']",
                ".company-name",
            ],
            "detailSelectors": [
                ".job-detail-summary__company-name",
                ".job-company-info__name",
                "a[href*='company.zhaopin.com']",
                "[class*='company-name']",
                "[class*='companyName']",
            ],
            "structuredFields": ["hiringOrganization.name", "company.name", "companyName"],
        },
        "capabilities": {
            "search": True,
            "companyName": True,
            "greeting": True,
            "initialAttachment": True,
            "pdfResume": False,
            "imageMessage": False,
            "platformResume": True,
            "messagePolling": False,
        },
        "note": "自动投递使用智联简历和默认招呼。",
    },
    "job51": {
        "id": "job51",
        "name": "前程无忧",
        "status": "available",
        "implemented": True,
        "homeUrl": "https://www.51job.com/",
        "requiredJobFields": ["title", "company", "detail"],
        "companyExtraction": {
            "listSelectors": [".joblist-item .cname", ".cname", "a.comp"],
            "detailSelectors": [
                "a[href*='.51job.com'][class*='company']",
                "[class*='company-name']",
                ".com_name",
            ],
            "structuredFields": ["hiringOrganization.name", "company.name", "companyName"],
        },
        "capabilities": {
            "search": True,
            "companyName": True,
            "greeting": False,
            "initialAttachment": False,
            "pdfResume": False,
            "imageMessage": False,
            "platformResume": True,
            "messagePolling": False,
        },
        "note": "自动投递使用平台简历。校招需手动申请。",
    },
}


def list_platforms() -> list[dict]:
    return list(PLATFORMS.values())
